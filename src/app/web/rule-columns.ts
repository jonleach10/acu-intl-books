// The three lists of rules, pure: their columns in the page's order, how each is filled in, and the words for what a
// change would fill. Whether a value can be saved is the server's to say. No DOM types here, so the tests run it on Node.

import type { RuleChangeBody, RulePreview, RulesView } from "../api";
import type { FieldOption } from "./choice-field";

export type RuleList = RuleChangeBody["tab"];
export type RulesShown = Extract<RulesView, { state: "ready" }>;
export type AnyRule = RulesShown["vendors" | "credits" | "tags"][number];
/** A rule's texts, or a form's, by the tab's own column names. */
export type RuleTexts = Readonly<Partial<Record<string, string>>>;

export const RULE_LISTS: readonly RuleList[] = ["Vendors", "Credits", "Tags"];

export interface RuleColumn {
  /** As the tab and the server name it. */
  column: string;
  /** On the page. */
  label: string;
  /** Null for a field of text. */
  choice: {
    /** What the list holds, with its article for "Choose ... from the list". */
    what: string;
    a: string;
    options: (view: RulesShown) => string[];
  } | null;
  /** The format, an example or what it is for, under a field the rule has nothing in. */
  hint: string | null;
  /** What a screen reader says after the label, to tell two like it apart. */
  spoken: string | null;
}

const text = (column: string, label: string, hint: string | null = null): RuleColumn => ({
  ...{ column, label, hint, spoken: null },
  choice: null,
});
const category = (column: string, label: string, side: "out" | "in"): RuleColumn => ({
  ...{ column, label, hint: `For payments ${side}.`, spoken: `for payments ${side}` },
  choice: { what: "Category", a: "a Category", options: ({ categories }) => categories[side] },
});

export const BANK_TEXT = "Bank text starts with";
const VENDOR_RULE = "Vendor rule";

/** The vendor comes first: the list goes by it, and it is what the admin looks for. */
export const RULE_COLUMNS: Record<RuleList, readonly RuleColumn[]> = {
  Vendors: [
    text("Vendor", "Vendor"),
    text(BANK_TEXT, "Bank Text Starts With", "The start of the bank's text, such as EXAMPLE BOOKS."),
    category("Category", "Category", "out"),
    category("Credit category", "Credit Category", "in"),
  ],
  Credits: [
    text("Counterparty starts with", "Counterparty Starts With", "Fill in this one or Text Contains."),
    text("Text contains", "Text Contains"),
    category("Category", "Category", "in"),
  ],
  Tags: [
    text("Tag", "Tag"),
    {
      column: VENDOR_RULE,
      label: "Vendor Rule",
      hint: "Leave it empty for a tag you put on by hand.",
      spoken: null,
      choice: { what: "vendor rule", a: "a vendor rule", options: vendorRules },
    },
    text("Months", "Months", "Such as Sep, Oct. Leave it empty for every month."),
  ],
};

/** The vendor rules that are on, by their bank text, which is how a tag names one. */
function vendorRules({ vendors }: RulesShown): string[] {
  return vendors.filter((r) => r.on && r.says === null && r.id !== null).map((r) => r.shows[BANK_TEXT]);
}

export function rulesOf(view: RulesShown, list: RuleList): readonly AnyRule[] {
  return { Vendors: view.vendors, Credits: view.credits, Tags: view.tags }[list];
}

/** What a field can hold: the list, then none. There is something to clear only when the rule has one. */
export function optionsFor({ choice }: RuleColumn, view: RulesShown, own: string): FieldOption[] {
  if (choice === null) return [];
  const all = choice.options(view).map((value) => ({ value, label: value }));
  const none = choice.what === "Category" ? "No Category" : "No Vendor Rule";
  return own === "" ? all : [...all, { value: "", label: none }];
}

const KIND: Record<RuleList, string> = { Vendors: "vendor", Credits: "credit", Tags: "tag" };
export const kindOf = (list: RuleList): string => KIND[list];

/** What a rule is called: its bank text, or its tag with the vendor rule that gives it. */
export function ruleName(list: RuleList, texts: RuleTexts): string {
  const at = (column: string): string => texts[column] ?? "";
  if (list === "Vendors") return at(BANK_TEXT) || at("Vendor");
  if (list === "Credits") return at("Counterparty starts with") || at("Text contains");
  return [at("Tag"), at(VENDOR_RULE)].filter((t) => t !== "").join(", ");
}

const plain = (words: string | undefined): string => (words ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** The columns that make a rule the one it is. */
const NAMED_BY: Record<RuleList, readonly string[]> = {
  Vendors: [BANK_TEXT],
  Credits: ["Counterparty starts with", "Text contains"],
  Tags: ["Tag", VENDOR_RULE],
};

/** The rule on the list that these texts name, whatever its capitals and spaces. */
export function ruleNamed(view: RulesShown, list: RuleList, texts: RuleTexts): AnyRule | null {
  const same = (shows: RuleTexts): boolean => NAMED_BY[list].every((c) => plain(shows[c]) === plain(texts[c]));
  return rulesOf(view, list).find((r) => r.id !== null && same(r.shows)) ?? null;
}

/** What a new rule needs before the server is asked what it fills: each ask reads every month. Null when it has it. */
export function stillNeeds(list: RuleList, texts: RuleTexts): string | null {
  const blank = (column: string): boolean => plain(texts[column]) === "";
  const missing = {
    Vendors: [...(blank("Vendor") ? ["Vendor"] : []), ...(blank(BANK_TEXT) ? ["Bank Text Starts With"] : [])],
    Credits: [
      ...(blank("Counterparty starts with") && blank("Text contains")
        ? ["Counterparty Starts With or Text Contains"]
        : []),
      ...(blank("Category") ? ["Category"] : []),
    ],
    Tags: blank("Tag") ? ["Tag"] : [],
  }[list];
  return missing.length === 0 ? null : `Fill in ${missing.join(" and ")} to see what this rule does.`;
}

const count = (n: number, one: string, more = `${one}s`): string =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;

/** What saving would do now, said before it is done. `texts`: the rule as it would be. */
export function effectWords(
  list: RuleList,
  texts: RuleTexts,
  { lines, categories, tags, withheld }: RulePreview,
): string {
  if (withheld !== null) return withheld;
  if (list === "Credits") return "New payments in follow this rule. Bank lines already filled stay as they are.";
  if (list === "Tags" && plain(texts[VENDOR_RULE]) === "") return "You can put this tag on any bank line.";
  if (list === "Tags") return "New bank lines follow this rule. Bank lines already filled stay as they are.";
  // After a changed Category the lines that have the old one look like the ones this would change.
  if (lines === 0) return "This fills no bank lines now. New ones follow the rule, and filled ones stay as they are.";
  const those = count(lines, "bank line");
  if (tags === 0) return `This fills ${those} with no Category.`;
  if (categories === 0) return `This fills ${those} with no tag.`;
  return `This fills ${those}: ${count(categories, "Category", "Categories")} and ${count(tags, "tag")}.`;
}

export const TURN_OFF_SAYS = "New bank lines no longer use this rule. Lines already filled stay as they are.";
