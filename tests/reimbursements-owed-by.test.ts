import { describe, expect, it } from "vitest";
import { debtorKey, owedBySuggestions, spellingFor } from "../src/shared/reimbursements/owed-by";

const lines = (...names: string[]) => names.map((owedBy) => ({ owedBy }));

describe("debtorKey", () => {
  it("trims, collapses inner spaces and lower-cases", () => {
    expect(debtorKey("  Spring   Group ")).toBe("spring group");
    expect(debtorKey("SPRING\tgroup")).toBe("spring group");
    expect(debtorKey("Spring Group")).toBe(debtorKey("spring group "));
  });
});

describe("owedBySuggestions", () => {
  it("gives each debtor's first spelling, most used first", () => {
    const ls = lines(
      "Another Program",
      "spring group",
      "Spring Group",
      "Another program",
      "SPRING GROUP",
      "The finance contact",
    );
    expect(owedBySuggestions(ls)).toEqual(["spring group", "Another Program", "The finance contact"]);
  });

  it("keeps first-seen order between debtors used as often", () => {
    expect(owedBySuggestions(lines("Beta", "Alpha", "alpha", "beta"))).toEqual(["Beta", "Alpha"]);
  });

  it("gives the first spelling trimmed, and nothing for empty names", () => {
    expect(owedBySuggestions(lines("  Spring  Group ", " "))).toEqual(["Spring  Group"]);
    expect(owedBySuggestions([])).toEqual([]);
  });
});

describe("spellingFor", () => {
  it("returns an earlier line's spelling when the key matches", () => {
    expect(spellingFor("spring group ", lines("Spring Group", "spring GROUP"))).toBe("Spring Group");
  });

  it("returns the typed name, trimmed and its inner spaces collapsed, when no line matches", () => {
    expect(spellingFor("  Muster  Choir ", lines("Spring Group"))).toBe("Muster Choir");
  });
});
