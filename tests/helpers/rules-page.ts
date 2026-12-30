// Made-up rules, as GET /api/rules gives them, for the tests of the Rules page.

import type { CreditRuleView, RulePreview, RulesView, TagRuleView, VendorRuleView } from "../../src/app/api";

type Ready = Extract<RulesView, { state: "ready" }>;
type Shared = "id" | "on" | "turnedOffOn" | "problems";

const shared = (id: string) => ({ id, on: true, turnedOffOn: null, problems: [] });

export function vendorRule(
  bankText: string,
  vendor: string,
  category = "",
  over: Partial<Pick<VendorRuleView, Shared | "says">> = {},
): VendorRuleView {
  return {
    ...shared(bankText.toLowerCase()),
    shows: {
      "Bank text starts with": bankText,
      Vendor: vendor,
      Category: category,
      "Credit category": "",
      "Never send to Claude": "",
      "Don't offer again": "",
      "Turned off on": over.on === false ? "01.10.2026" : "",
    },
    says: null,
    ...over,
  };
}

export const creditRule = (
  shows: Partial<CreditRuleView["shows"]>,
  over: Partial<CreditRuleView> = {},
): CreditRuleView => ({
  ...shared(Object.values(shows)[0]!.toLowerCase()),
  shows: { "Counterparty starts with": "", "Text contains": "", Category: "", "Turned off on": "", ...shows },
  ...over,
});

export const tagRule = (tag: string, vendorRule = "", months = "", over: Partial<TagRuleView> = {}): TagRuleView => ({
  ...shared(`${tag}|${vendorRule}`.toLowerCase()),
  shows: { Tag: tag, "Vendor rule": vendorRule, Months: months, "Turned off on": "" },
  ...over,
});

export const OFF = { on: false, turnedOffOn: "01.10.2026" };
export const BOOKS = vendorRule("EXAMPLE BOOKS", "Example Books", "Books");
export const CAFE = vendorRule("EXAMPLE CAFE", "Café Example");
export const GYM = vendorRule("EXAMPLE GYM", "Gym Example", "Events", OFF);

export const rulesRead = (over: Partial<Ready> = {}): Ready => ({
  state: "ready",
  vendors: [GYM, BOOKS, CAFE],
  credits: [
    creditRule({ "Text contains": "bonus", Category: "Refunds" }),
    creditRule({ "Counterparty starts with": "EXAMPLE PAYER", Category: "Other Income" }),
  ],
  tags: [tagRule("Term 1"), tagRule("Events", "EXAMPLE CAFE", "Sep, Oct")],
  otherCreditsCategory: "Other Income",
  categories: { out: ["Books", "Events", "Meals", "Medical"], in: ["Refunds", "Other Income"] },
  problems: [],
  ...over,
});

export const fills = (lines: number, over: Partial<RulePreview> = {}): RulePreview => ({
  ...{ lines, categories: lines, tags: 0, withheld: null, digest: `digest-${lines}` },
  ...over,
});
