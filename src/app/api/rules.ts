// The Rules screen's types: the vendor, credit and tag rules, each in its tab's order. Re-exported by src/app/api.ts.
// Every string is ready to show, with any bank reference the shared scrub knows left out; `id` is the only one that
// isn't for showing.

/** Something wrong with a rule. An error keeps the rule from working, and runs that use rules from starting. */
export interface RuleProblemView {
  level: "error" | "warning";
  text: string;
}

export interface RuleView<Column extends string> {
  /**
   * With `shows`, names the rule in a change: both go back as they came, so a change to a rule somebody edited since is
   * refused. Null for a row that lacks its bank text or tag, which only a fix in the tool spreadsheet can change. Two
   * rows have the same one while the tab holds a rule twice.
   */
  id: string | null;
  /** What each of the row's cells says, by column; "" when it is blank. */
  shows: Record<Column, string>;
  on: boolean;
  /** In the program's date format; null while the rule is on, or when the cell holds no date: a problem says so. */
  turnedOffOn: string | null;
  problems: RuleProblemView[];
}

/** A flag is Yes, in any capitals, or "". */
export type VendorRuleView = RuleView<
  | "Bank text starts with"
  | "Vendor"
  | "Category"
  | "Credit category"
  | "Never send to Claude"
  | "Don't offer again"
  | "Turned off on"
> & {
  /** What a row that only carries a flag does, since it is no rule; null for a rule. */
  says: string | null;
};
/** One of the two texts is filled in. The first rule that fits a payment in decides it, so the order counts. */
export type CreditRuleView = RuleView<"Counterparty starts with" | "Text contains" | "Category" | "Turned off on">;
/** A blank Vendor rule is a tag no vendor rule gives, and blank Months are every month. */
export type TagRuleView = RuleView<"Tag" | "Vendor rule" | "Months" | "Turned off on">;

/** GET /api/rules. A tool spreadsheet that can't be read is a 502 with an error to show. */
export type RulesView =
  | {
      state: "ready";
      vendors: VendorRuleView[];
      credits: CreditRuleView[];
      tags: TagRuleView[];
      /** The Category of a payment in that no rule covers; null while it isn't filled in. */
      otherCreditsCategory: string | null;
      /** The Categories a rule can give, for a payment out and for one in. None while the Categories tab has a problem. */
      categories: { out: string[]; in: string[] };
      /** What is wrong beside the rules themselves: a tab, the Categories or the setting. */
      problems: RuleProblemView[];
    }
  /** The tool spreadsheet or its rule tabs aren't set up, so there are no rules to list. */
  | { state: "unavailable"; message: string };

/** A rule as the list showed it: its `id` and `shows`, sent back as they came. */
export interface RuleNamed {
  id: string;
  shows: Record<string, string>;
}

/**
 * A change to one rule. `fields` are by column: "" clears one, one left out stays as it is or blank in a new rule, and a
 * field that says what the rule says already is no change, so a form may send them all.
 */
export type RuleChangeBody = { tab: "Vendors" | "Credits" | "Tags" } & (
  | { do: "add"; fields: Record<string, string> }
  | { do: "edit"; rule: RuleNamed; fields: Record<string, string> }
  | { do: "turn off" | "turn on"; rule: RuleNamed }
);

/** POST /api/rules/preview, with a RuleChangeBody: what the change would fill. It writes nothing. */
export interface RulePreview {
  /** How many bank lines get a Category, a Tag or both; and how many cells of each. */
  lines: number;
  categories: number;
  tags: number;
  /** Why none is filled though the rule may cover some; null when nothing holds them back. */
  withheld: string | null;
  /** Stands for the change and the lines it fills. Saving sends it back as it is. */
  digest: string;
}

/** Saving a change: the same body as the preview's, with the preview's digest. */
export type RuleSaveBody = RuleChangeBody & { digest: string };

/** The rule is saved. The four counts add up to the preview's lines. */
export interface RuleSaved {
  saved: true;
  /** Lines that hold what the rule gives them, by this save or already. */
  filled: number;
  /** Lines that changed since the preview, or that the rules give something else by now. They stay whole as they are. */
  leftAlone: number;
  /** Lines that couldn't be written. The same request again fills them, and doesn't write the rule again. */
  notFilled: number;
  /** Lines Google gave no clear answer for, so they may be filled or not. The same request again settles it. */
  notSure: number;
  /** All of that in words, ready to show; null for a change that fills nothing. */
  says: string | null;
  /**
   * The Change to undo: the one that holds the rule's cells, or of a save that only finishes an earlier one, that one's.
   * With no such one, a bank line's that this save filled. Left out when nothing was changed. Never shown.
   */
  change?: string;
  /** Some lines weren't filled because a write failed: the problem that was kept. */
  problemId?: string;
}

/**
 * 409 with `rule`: the rule isn't as the list showed it, and `rule` is how it is now, null when it is gone. 409 with
 * `preview`: it would fill other lines than the admin confirmed, and `preview` is what it fills now. 409 with neither: a
 * run is going, or the tab changed in that moment. 422 with `refusals`: what can't be saved, a sentence for each. 422
 * without: Settings or the rules aren't ready. 400: the request isn't one. 502: something failed.
 */
export interface RuleRefused {
  error: string;
  /** `field` is the column a sentence belongs beside, or null for the change as a whole. */
  refusals?: { field: string | null; sentence: string }[];
  rule?: VendorRuleView | CreditRuleView | TagRuleView | null;
  preview?: RulePreview;
  /** When it failed: the problem that was kept, as Refused has it. */
  problemId?: string;
}
