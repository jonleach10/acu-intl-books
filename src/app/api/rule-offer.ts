// The rule offer after a save of a bank line's Category or Tag: asking for it, which no save waits for, and asking again
// with other fields. Re-exported by src/app/api.ts. Every text is ready to show, but `id`, `kind`, `sets` and `why`.

/**
 * POST /api/lines/:id/offer: whether what the line holds now is worth a vendor rule. It reads every month and writes
 * nothing. 400 when the request isn't one, 502 when that can't be worked out.
 */
export interface OfferFor {
  /** What the save set. */
  set: ("category" | "tag")[];
}

export interface RuleOfferAnswer {
  /** Null when there is no rule to offer. */
  offer: RuleOfferView | null;
  /** Why the Category and the Tag bring no rule, each by itself; null for one that does, and when that can't be told. */
  why: { category: string | null; tag: string | null };
  /** What to tell the admin: why there is no offer, or that there is something to choose. */
  says: string[];
}

export interface RuleOfferView {
  /** Names the offer when it is asked again. */
  id: string;
  /**
   * Set when nothing says whether the line is a payment out or in, and its Category can be for both: the admin must choose,
   * and this is the one shown, payments out first.
   */
  side: "out" | "in" | null;
  /** One. Two when one rule decides the line's Category and another its tags. */
  rules: OfferedRule[];
}

/** A vendor rule as it would be once taken. */
export interface OfferedRule {
  /** `change` is the rule that has this bank text now. */
  kind: "add" | "change";
  bankText: string;
  vendor: string;
  /** "" for none. */
  category: string;
  creditCategory: string;
  /** Each with its months, "Sep, Oct"; "" for every month. */
  tags: { tag: string; months: string }[];
  /** Which of these the admin's value goes in. `lines` is about these alone. */
  sets: ("category" | "creditCategory" | "tags")[];
  says: string[];
  /** Why it can't be added as it is, each beside its field (a column of Vendors), or null for the rule as a whole. */
  refusals: { field: string | null; sentence: string }[];
  /** The bank lines it covers, for each cell it sets; null for the other cell, and for both while it can't be added. */
  lines: { category: OfferedLines | null; tag: OfferedLines | null };
}

export interface OfferedLines {
  /** "Matches 12 bank lines: 3 filled now, 2 proposed for you to check." */
  head: string;
  /** Empty now. */
  filledNow: OfferedLine[];
  /** Hold something else, and keep it. */
  proposed: OfferedLine[];
  /** Hold the rule's value. */
  alreadyMatch: OfferedLine[];
}

export interface OfferedLine {
  vendor: string;
  /** Null when it can't be read. */
  date: string | null;
  amount: string;
  /** "October 2026". */
  month: string;
  /** "" when the cell is empty. */
  holds: string;
  gives: string;
  /** How the line was matched when the bank's text didn't say; null when it did. */
  note: string | null;
}

/**
 * POST /api/offers/:id/preview: the offer with these fields in place of its own, from what was read when it opened. A bank
 * text and a vendor are for a rule to add, a side for an offer that has one. 410 when the offer has ended, 400 when the
 * request isn't one. It writes nothing.
 */
export interface OfferAsk {
  bankText?: string;
  vendor?: string;
  side?: "out" | "in";
}

/** POST /api/offers/:id/take and /stop: one of an offer's rules, with the fields its preview was asked with. */
export type OfferTake = OfferAsk & {
  /** Its place among the offer's rules; the first when left out. */
  rule?: number;
};

/** The rule is saved. The first four counts add up to the lines the preview would fill. */
export interface OfferTaken {
  saved: true;
  /** Lines that hold what the rule gives them, by this click or already. */
  filled: number;
  /** Lines that changed since the preview. Those that hold something else by now are among `proposed` too. */
  leftAlone: number;
  notFilled: number;
  /** Lines Google gave no clear answer for. */
  notSure: number;
  /** Lines that hold something else than the rule gives, with an open proposal each. */
  proposed: number;
  /** All of that in words; null when there is nothing to say. */
  says: string | null;
  /** The Change to undo: the one that holds the rule's cells. Never shown. */
  change: string;
  /** Something that goes with the rule isn't in yet, in words. The same request again finishes it. */
  missed?: string;
  /** Some lines or proposals aren't in because something failed: the problem that was kept, as Refused has it. */
  problemId?: string;
}

/**
 * 410: the offer has ended. 409: a run is going, or the rules or the lines changed since it opened, and nothing was
 * written. 422 with `refusals`: a field that can't be saved. 422 without: Settings, the rules or the tabs aren't ready. 400:
 * the request isn't one. 502: something failed.
 */
export interface OfferRefused {
  error: string;
  refusals?: { field: string | null; sentence: string }[];
  /** When it failed: the problem that was kept, as Refused has it. */
  problemId?: string;
}
