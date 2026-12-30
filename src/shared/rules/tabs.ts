// The tool spreadsheet's rule tabs (ADR 0001): their names and header rows. Every tab is read by
// header name, never by position. Rules are never deleted: one that no longer applies has a date in Turned off
// on.

/** One row per vendor rule. Key: Bank text starts with, unique across the tab, turned-off rows included. */
export const VENDORS_TAB = "Vendors";
export const VENDORS_HEADERS = [
  "Bank text starts with",
  "Vendor",
  "Category",
  "Credit category",
  "Never send to Claude",
  "Don't offer again",
  "Turned off on",
] as const;

/** One row per credit rule, exactly one of the two match columns filled. Applied in row order. */
export const CREDITS_TAB = "Credits";
export const CREDITS_HEADERS = ["Counterparty starts with", "Text contains", "Category", "Turned off on"] as const;

/** One row per tag and vendor rule; a blank Vendor rule is a tag with no vendor. Key: Tag with Vendor rule. */
export const TAGS_TAB = "Tags";
export const TAGS_HEADERS = ["Tag", "Vendor rule", "Months", "Turned off on"] as const;
