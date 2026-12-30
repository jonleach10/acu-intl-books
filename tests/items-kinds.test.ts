// The registry of the twelve kinds of needs-attention item.

import { describe, expect, it } from "vitest";
import { KINDS, mostSpecificKind } from "../src/shared/items/kinds";

describe("the kinds", () => {
  it("are these twelve", () => {
    const table = [...KINDS.values()].map((k) => [
      k.number,
      k.name,
      k.source,
      k.wait === null ? "none" : `${k.wait.days} from ${k.wait.from}`,
      k.subjects.join(" or ") + (k.fingerprint ? " #" : ""),
      k.dismissable ? "can be dismissed" : "",
    ]);
    expect(table).toEqual([
      [1, "Missing Receipt", "live", "waitForReceiptDays from booking date", "row", ""],
      [2, "Receipt With No Row", "stored", "waitForBankDays from wait from", "file", ""],
      [3, "Unsure Match", "stored", "none", "file", ""],
      [4, "Couldn't Read", "stored", "none", "file", ""],
      [5, "Waiting to Read Too Long", "stored", "waitForClaudeDays from wait from", "file", ""],
      [6, "Personal Card?", "stored", "none", "file", ""],
      [7, "No Category", "live", "none", "row", ""],
      [8, "Amazon Invoices to Check", "stored", "none", "row #", ""],
      [9, "Recheck Proposal", "stored", "none", "row #", "can be dismissed"],
      [10, "Cash Unaccounted", "live", "waitForReceiptDays from month's last day", "month", ""],
      [11, "Possible Duplicate or Missing Chip", "stored", "none", "file or row #", "can be dismissed"],
      [12, "Sharing", "stored", "none", "permission #", "can be dismissed"],
    ]);
  });

  it("are found by their number", () => {
    expect([...KINDS].filter(([n, k]) => n !== k.number)).toEqual([]);
  });

  it("each go by a fingerprint when they can be dismissed, so a change brings the item back", () => {
    expect([...KINDS.values()].filter((k) => k.dismissable && !k.fingerprint)).toEqual([]);
  });
});

describe("the most specific kind on one bank line", () => {
  it("goes 8, 9, 11, 1, then 7", () => {
    const left = [7, 1, 11, 9, 8];
    const order: (number | null)[] = [];
    while (left.length > 0) {
      const kind = mostSpecificKind(left);
      order.push(kind);
      left.splice(left.indexOf(kind!), 1);
    }
    expect(order).toEqual([8, 9, 11, 1, 7]);
  });

  it("ranks every kind that can sit on a bank line", () => {
    const onRows = [...KINDS.values()].filter((k) => k.subjects.includes("row")).map((k) => k.number);
    expect(onRows.filter((n) => mostSpecificKind([n]) !== n)).toEqual([]);
  });

  it("is null when no kind given sits on a bank line", () => {
    expect(mostSpecificKind([])).toBeNull();
    expect(mostSpecificKind([2, 10, 13])).toBeNull();
  });
});
