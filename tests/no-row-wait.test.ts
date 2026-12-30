import { describe, expect, it } from "vitest";
import { parseDate } from "../src/shared/dates";
import { renewWait, waitingUntil } from "../src/shared/no-row/wait";

describe("renewWait", () => {
  it("counts from today (Q10 (a)): on 19.11 with 5 days it waits until 24.11", () => {
    expect(renewWait(parseDate("19.11.2026"), 5)).toEqual({
      waitFrom: parseDate("19.11.2026"),
      until: parseDate("24.11.2026"),
    });
  });

  it("takes the program's wait", () => {
    expect(renewWait(parseDate("19.11.2026"), 3).until).toEqual(parseDate("22.11.2026"));
  });

  it("crosses a month end and a year end", () => {
    expect(renewWait(parseDate("28.11.2026"), 5).until).toEqual(parseDate("03.12.2026"));
    expect(renewWait(parseDate("29.12.2026"), 5).until).toEqual(parseDate("03.01.2027"));
  });
});

describe("waitingUntil", () => {
  it("is Wait from plus the wait: the day the item needs the admin again", () => {
    expect(waitingUntil(parseDate("19.11.2026"), 5)).toEqual(parseDate("24.11.2026"));
  });

  it("counts a blank Wait from from the date the item was added, which the caller passes", () => {
    const added = parseDate("14.11.2026");
    expect(waitingUntil(added, 5)).toEqual(parseDate("19.11.2026"));
  });
});
