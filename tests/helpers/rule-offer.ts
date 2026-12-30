// A made-up rule offer, as the server answers with it, for the tests of its screen.

import type { OfferedLine, OfferedLines, OfferedRule, RuleOfferAnswer } from "../../src/app/api";

/** A bank line the rule covers. */
export const covered = (vendor: string, over: Partial<OfferedLine> = {}): OfferedLine => ({
  vendor,
  date: "05.09.2026",
  amount: "€7.50",
  month: "September 2026",
  holds: "",
  gives: "Travel",
  note: null,
  ...over,
});

/** The groups with their count, worded as the server words it. */
export function coveredLines(groups: Partial<Omit<OfferedLines, "head">> = {}): OfferedLines {
  const { filledNow = [], proposed = [], alreadyMatch = [] } = groups;
  const n = filledNow.length + proposed.length + alreadyMatch.length;
  const head = `Matches ${n} bank ${n === 1 ? "line" : "lines"}: ${filledNow.length} filled now, ${proposed.length} proposed for you to check.`;
  return { head, filledNow, proposed, alreadyMatch };
}

/** A new rule for the example kiosk, which fills two lines and proposes one. */
export const offeredRule = (over: Partial<OfferedRule> = {}): OfferedRule => ({
  kind: "add",
  bankText: "EXAMPLE KIOSK 12",
  vendor: "Example Kiosk",
  category: "Travel",
  creditCategory: "",
  tags: [],
  sets: ["category"],
  says: [],
  refusals: [],
  lines: {
    category: coveredLines({
      filledNow: [covered("Example Kiosk"), covered("Example Kiosk", { date: "12.09.2026" })],
      proposed: [covered("Example Kiosk", { date: "19.09.2026", holds: "Meals" })],
      alreadyMatch: [covered("Example Kiosk", { date: "03.10.2026", amount: "€24.90", holds: "Travel" })],
    }),
    tag: null,
  },
  ...over,
});

export const changedRule = (over: Partial<OfferedRule> = {}): OfferedRule =>
  offeredRule({
    kind: "change",
    bankText: "EXAMPLE KIOSK",
    says: ["The vendor rule for EXAMPLE KIOSK gives Meals."],
    ...over,
  });

export const offerOf = (
  rules: OfferedRule[] = [offeredRule()],
  { id = "offer-1", side = null, says = [] }: { id?: string; side?: "out" | "in" | null; says?: string[] } = {},
): RuleOfferAnswer => ({
  offer: { id, side, rules },
  why: { category: null, tag: "not set" },
  says,
});

export const noOfferBecause = (...says: string[]): RuleOfferAnswer => ({
  offer: null,
  why: { category: "turned off", tag: "not set" },
  says,
});
