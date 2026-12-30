// Rule text that holds a bank identifier (#66 §13, ADR 0002): never written to the rule tabs. Synthetic values only.

import { describe, expect, it } from "vitest";
import {
  CREDITS_HEADERS,
  CREDITS_TAB,
  TAGS_HEADERS,
  TAGS_TAB,
  VENDORS_HEADERS,
  VENDORS_TAB,
} from "../src/shared/rules/tabs";
import { cutBeforeBankId, mayHoldBankId, ruleTextProblem } from "../src/shared/rules/text-check";

describe("ruleTextProblem", () => {
  it.each([
    ["an IBAN in one piece", "EXAMPLE SHOP DE00123456781234567890"],
    ["an IBAN in groups", "EXAMPLE SHOP DE00 1234 5678 1234 5678 90"],
    ["a creditor ID shape", "EXAMPLE BOOKS DE00ZZZ00000012345"],
    ["an 8-digit run", "EXAMPLE SHOP 12345678"],
    ["a labelled mandate reference", "EXAMPLE SHOP Mandatsreferenz: ABC-12"],
    ["a grouped card number", "EXAMPLE SHOP 1111 2222 3333 4444"],
  ])("names %s", (_what, text) => {
    expect(ruleTextProblem(text)).toBe("It holds a bank reference. Use the name part only.");
  });

  it.each([
    ["a plain name", "EXAMPLE BOOKS"],
    ["a name with a short number", "EXAMPLE SHOP 42 MUSTERSTADT"],
    ["an Amazon order number", "AMAZON 302-1234567-1234567"],
    ["an empty text", ""],
  ])("finds nothing in %s", (_what, text) => {
    expect(ruleTextProblem(text)).toBeNull();
  });
});

describe("cutBeforeBankId", () => {
  it.each([
    ["in one piece", "DE00123456781234567890"],
    ["in fours", "DE00 1234 5678 1234 5678 90"],
    ["with two spaces", "DE00  1234  5678  1234  5678  90"],
    ["in fives", "DE00 12345 67812 34567 890"],
    ["with dots", "DE00.1234.5678.1234.5678.90"],
    ["with hyphens and a line break", "DE00-1234-5678\n1234-5678-90"],
    ["in lower case", "de00123456781234567890"],
    ["with letters, in lower case", "gb00abcd12345612345678"],
    ["with its check digits apart", "DE 00 1234 5678 1234 5678 90"],
    ["with an O read for a 0", "DEOO 1234 5678 1234 5678 90"],
    ["a creditor ID in groups", "DE00 ZZZ 0000 0012 345"],
    ["an account number in groups", "123 456 789"],
    ["a card number with hyphens", "1111-2222-3333-4444"],
  ])("cuts before a number %s, and keeps none of it", (_what, number) => {
    expect(cutBeforeBankId(`EXAMPLE CLINIC ${number}`)).toEqual({ text: "EXAMPLE CLINIC", cut: true });
    expect(cutBeforeBankId(`EXAMPLE CLINIC ${number} MUSTERSTADT`)).toEqual({ text: "EXAMPLE CLINIC", cut: true });
    expect(cutBeforeBankId(number)).toEqual({ text: "", cut: true });
    expect(mayHoldBankId(number)).toBe(true);
  });

  it.each([
    "EXAMPLE BOOKS",
    "EXAMPLE SHOP 42 MUSTERSTADT",
    "SHOP24 EXAMPLE STREET MUSTERSTADT",
    "AB12 EXAMPLE SERVICES MUSTERSTADT",
    "EXAMPLE SHOP 1234 567",
    "",
  ])("leaves %j whole", (text) => {
    expect(cutBeforeBankId(text)).toEqual({ text, cut: false });
    expect(mayHoldBankId(text)).toBe(false);
  });
});

describe("the rule tabs", () => {
  it("names the three tabs and their headers, as plan 66 §4.1 lists them", () => {
    expect(VENDORS_TAB).toBe("Vendors");
    expect(VENDORS_HEADERS).toEqual([
      "Bank text starts with",
      "Vendor",
      "Category",
      "Credit category",
      "Never send to Claude",
      "Don't offer again",
      "Turned off on",
    ]);
    expect(CREDITS_TAB).toBe("Credits");
    expect(CREDITS_HEADERS).toEqual(["Counterparty starts with", "Text contains", "Category", "Turned off on"]);
    expect(TAGS_TAB).toBe("Tags");
    expect(TAGS_HEADERS).toEqual(["Tag", "Vendor rule", "Months", "Turned off on"]);
  });
});
