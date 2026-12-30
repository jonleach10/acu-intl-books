// Month tabs' titles (tabs.ts). The app decides by them what a month is.

import { describe, expect, it } from "vitest";
import { monthTabTitle, parseMonthTab } from "../src/shared/tabs";

describe("month tabs", () => {
  it("writes a title and reads it back", () => {
    expect(monthTabTitle(2026, 7)).toBe("(7) July 2026");
    expect(parseMonthTab("(12) December 2026")).toEqual({ year: 2026, month: 12 });
  });

  it("takes no title whose number and month's name disagree, nor any other tab", () => {
    expect(parseMonthTab("(7) June 2026")).toBeNull();
    expect(parseMonthTab("(13) December 2026")).toBeNull();
    expect(parseMonthTab("Sheet1")).toBeNull();
  });
});
