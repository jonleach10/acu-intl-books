import { describe, expect, it } from "vitest";
import { type CalendarDate, parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import {
  doubtOf,
  type Doubt,
  type DoubtSource,
  type FreshParse,
  type RowSeen,
} from "../src/shared/reading/correct/doubt";
import type { ShowFormat } from "../src/shared/reading/correct/form";
import { UNSURE, type Unsure } from "../src/shared/reading/free/judge";
import type { FreeParse } from "../src/shared/reading/free/parse";
import type { NeedsYouReason } from "../src/tools/receipts-inbox/match";

// Synthetic data only.
const date = (text: string): CalendarDate => parseDate(text);
const EURO: ShowFormat = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" };
const GERMAN_ISO: ShowFormat = { moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "YYYY-MM-DD" };

const PARSE: FreeParse = {
  totals: [2450, 2600],
  dates: [date("07.10.2026"), date("08.10.2026")],
  vendors: ["Kaufmuster", "Muster Café"],
  cards: ["0007"],
  personalCard: true,
  paidBy: "card",
  kind: "receipt",
  doubts: [],
};
const fresh = (why: Unsure | null, parse: Partial<FreeParse> = {}): FreshParse => ({
  parse: { ...PARSE, ...parse },
  why,
});
const ROW: RowSeen = { vendor: "Muster Café", amountCents: 1840, date: date("20.10.2026") };

describe("doubtOf: the head line, field and hint from the source", () => {
  it.each<[string, DoubtSource, Doubt]>([
    ["kind 2", { kind: 2, cash: false, copy: false }, { reason: "No bank line fits yet.", field: null, hint: null }],
    [
      "kind 2, paid in cash",
      { kind: 2, cash: true, copy: false },
      { reason: "It was paid in cash, so no bank line fits.", field: "paidBy", hint: null },
    ],
    [
      "kind 2, a copy",
      { kind: 2, cash: false, copy: true },
      { reason: "This looks like a copy of a receipt already on a bank line.", field: null, hint: null },
    ],
    [
      "kind 3, ambiguous",
      { kind: 3, reason: "ambiguous", row: ROW },
      { reason: "More than one bank line fits.", field: null, hint: null },
    ],
    [
      "kind 3, clash",
      { kind: 3, reason: "clash", row: ROW },
      { reason: "More than one bank line fits.", field: null, hint: null },
    ],
    [
      "kind 3, a tip",
      { kind: 3, reason: "tip?", row: ROW },
      {
        reason: "The bank took more than this receipt shows. Was there a tip?",
        field: "total",
        hint: "The bank line is €18.40.",
      },
    ],
    [
      "kind 3, the vendor disagrees",
      { kind: 3, reason: "vendor-disagrees", row: ROW },
      {
        reason: "The vendor doesn't match the bank line it would go on.",
        field: "vendor",
        hint: "The bank line's vendor is Muster Café.",
      },
    ],
    [
      "kind 3, a named row that isn't open",
      { kind: 3, reason: "target-invalid", row: null },
      { reason: "The bank line named for this receipt isn't open.", field: null, hint: null },
    ],
    [
      "kind 3, taken off this bank line by an undo",
      { kind: 3, reason: "undone", row: ROW },
      { reason: "This receipt was taken off this bank line before.", field: null, hint: null },
    ],
    ["kind 6", { kind: 6 }, { reason: "This card is on your list of personal cards.", field: "card", hint: null }],
    ["kind 5", { kind: 5, days: 3 }, { reason: "Claude hasn't been available for 3 days.", field: null, hint: null }],
    ["Show Receipt, no item", { kind: null }, { reason: null, field: null, hint: null }],
  ])("%s", (_, source, doubt) => {
    expect(doubtOf(source, null, EURO)).toEqual(doubt);
  });

  it("kind 5 says one day in the singular", () => {
    expect(doubtOf({ kind: 5, days: 1 }, null, EURO).reason).toBe("Claude hasn't been available for 1 day.");
  });

  it("a kind 3 reason with no row resolved gives no hint", () => {
    expect(doubtOf({ kind: 3, reason: "tip?", row: null }, null, EURO)).toMatchObject({ field: "total", hint: null });
    expect(doubtOf({ kind: 3, reason: "vendor-disagrees", row: null }, null, EURO)).toMatchObject({
      field: "vendor",
      hint: null,
    });
  });

  it("a copy paid in cash is told as a copy", () => {
    expect(doubtOf({ kind: 2, cash: true, copy: true }, null, EURO).reason).toBe(
      "This looks like a copy of a receipt already on a bank line.",
    );
  });
});

describe("doubtOf: a kind 4 message is passed through as stored", () => {
  it.each([
    "Couldn't read: the scan is too faint.",
    "Held: bank details on page 2 – type its vendor, amount and date.",
    "Ünlesbar · Seite 1",
    "",
  ])("%j", (message) => {
    expect(doubtOf({ kind: 4, message }, null, EURO).reason).toBe(message);
    expect(doubtOf({ kind: 4, message }, fresh("several-totals"), EURO).reason).toBe(message);
  });
});

describe("doubtOf: the field and hint from the fresh parse, when the source names none", () => {
  it.each<[Unsure | null, Partial<FreeParse>, Pick<Doubt, "field" | "hint">]>([
    ["no-total", { totals: [] }, { field: "total", hint: null }],
    ["several-totals", {}, { field: "total", hint: "The receipt shows €24.50 and €26.00." }],
    [
      "several-totals",
      { totals: [2450, 2600, 99] },
      { field: "total", hint: "The receipt shows €24.50, €26.00 and €0.99." },
    ],
    ["no-date", { dates: [] }, { field: "date", hint: null }],
    ["several-dates", {}, { field: "date", hint: "The receipt shows 07.10.2026 and 08.10.2026." }],
    ["no-vendor", { vendors: [] }, { field: "vendor", hint: null }],
    ["several-vendors", {}, { field: "vendor", hint: "The receipt names Kaufmuster and Muster Café." }],
    ["cash", { paidBy: "cash" }, { field: "paidBy", hint: null }],
    ["personal-card", {}, { field: "card", hint: null }],
    ["refund", {}, { field: "total", hint: null }],
    ["other-currency", {}, { field: "total", hint: null }],
    ["total-unclear", { totals: [2450] }, { field: "total", hint: "The receipt shows €24.50." }],
    ["date-unclear", { dates: [date("07.10.2026")] }, { field: "date", hint: "The receipt shows 07.10.2026." }],
    ["date-unconfirmed", { dates: [date("07.10.2026")] }, { field: "date", hint: "The receipt shows 07.10.2026." }],
    ["not-by-card", { dates: [date("07.10.2026")] }, { field: "date", hint: "The receipt shows 07.10.2026." }],
    ["vendor-unclear", { vendors: ["Kaufmuster"] }, { field: "vendor", hint: "The receipt names Kaufmuster." }],
    ["no-row", {}, { field: null, hint: null }],
    ["several-rows", {}, { field: null, hint: null }],
    ["vendor-not-row's", {}, { field: null, hint: null }],
    [null, {}, { field: null, hint: null }],
  ])("%s", (why, parse, expected) => {
    expect(doubtOf({ kind: 4, message: "Stored." }, fresh(why, parse), EURO)).toEqual({
      reason: "Stored.",
      ...expected,
    });
  });

  it("kinds 2, 3 and 5 take the parse's field when they name none", () => {
    for (const source of [
      { kind: 2, cash: false, copy: false },
      { kind: 3, reason: "ambiguous", row: ROW },
      { kind: 5, days: 3 },
    ] as const)
      expect(doubtOf(source, fresh("several-dates"), EURO)).toMatchObject({
        field: "date",
        hint: "The receipt shows 07.10.2026 and 08.10.2026.",
      });
  });

  it("a source with a field wins over the parse's, and takes no hint from it", () => {
    expect(doubtOf({ kind: 6 }, fresh("several-totals"), EURO)).toEqual({
      reason: "This card is on your list of personal cards.",
      field: "card",
      hint: null,
    });
    expect(doubtOf({ kind: 3, reason: "tip?", row: ROW }, fresh("several-dates"), EURO)).toMatchObject({
      field: "total",
      hint: "The bank line is €18.40.",
    });
    expect(doubtOf({ kind: 2, cash: true, copy: false }, fresh("no-vendor"), EURO)).toMatchObject({
      field: "paidBy",
      hint: null,
    });
  });

  it("with no fresh parse, no hint, and the field only from the source", () => {
    expect(doubtOf({ kind: 4, message: "Stored." }, null, EURO)).toEqual({
      reason: "Stored.",
      field: null,
      hint: null,
    });
    expect(doubtOf({ kind: 2, cash: false, copy: false }, null, EURO)).toMatchObject({ field: null, hint: null });
  });

  it("shows amounts and dates in the program's format", () => {
    expect(doubtOf({ kind: 4, message: "m" }, fresh("several-totals"), GERMAN_ISO).hint).toBe(
      "The receipt shows 24,50 € and 26,00 €.",
    );
    expect(doubtOf({ kind: 4, message: "m" }, fresh("several-dates"), GERMAN_ISO).hint).toBe(
      "The receipt shows 2026-10-07 and 2026-10-08.",
    );
    expect(doubtOf({ kind: 3, reason: "tip?", row: ROW }, null, GERMAN_ISO).hint).toBe("The bank line is 18,40 €.");
  });
});

describe("doubtOf: Show Receipt (no item) takes its head line from the parse's field", () => {
  it.each<[Unsure, Partial<FreeParse>, string]>([
    ["no-total", { totals: [] }, "No total could be found on this receipt."],
    ["several-totals", {}, "Two totals on this receipt: Which one was paid?"],
    ["several-totals", { totals: [1, 2, 3] }, "Several totals on this receipt: Which one was paid?"],
    ["no-date", { dates: [] }, "No date could be found on this receipt."],
    ["several-dates", {}, "More than one date on this receipt: Which is the day it was paid?"],
    ["no-vendor", { vendors: [] }, "This vendor isn't in your vendor list yet."],
    ["several-vendors", {}, "More than one vendor is named on this receipt."],
    ["cash", { paidBy: "cash" }, "It was paid in cash, so no bank line fits."],
    ["personal-card", {}, "This card is on your list of personal cards."],
    ["refund", {}, "This looks like a refund, not a payment."],
    ["other-currency", {}, "This receipt shows an amount in another currency."],
    ["total-unclear", { totals: [2450] }, "The total found on this receipt may not be what was paid."],
    ["date-unclear", {}, "The date found on this receipt may not be the day it was paid."],
    ["date-unconfirmed", {}, "The bank doesn't show this date for the payment, so check that it was read right."],
    ["not-by-card", {}, "This doesn't show a card payment, so its date can't be checked with the bank."],
    ["vendor-unclear", {}, "The vendor named on this receipt may not be who was paid."],
  ])("%s", (why, parse, reason) => {
    expect(doubtOf({ kind: null }, fresh(why, parse), EURO).reason).toBe(reason);
  });

  it("no head line when the parse names no field", () => {
    for (const why of ["no-row", "several-rows", "vendor-not-row's", null] as const)
      expect(doubtOf({ kind: null }, fresh(why), EURO)).toEqual({ reason: null, field: null, hint: null });
  });
});

describe("doubtOf: never a card's digits", () => {
  it("no head line or hint holds the card's last four", () => {
    const sources: DoubtSource[] = [
      { kind: 2, cash: false, copy: false },
      { kind: 2, cash: true, copy: false },
      { kind: 3, reason: "tip?", row: ROW },
      { kind: 3, reason: "vendor-disagrees", row: ROW },
      { kind: 5, days: 3 },
      { kind: 6 },
      { kind: null },
    ];
    const whys: (Unsure | null)[] = [...UNSURE, null];
    for (const source of sources)
      for (const why of [...whys.map((w) => fresh(w)), null]) {
        const { reason, hint } = doubtOf(source, why, EURO);
        expect(`${reason ?? ""} ${hint ?? ""}`).not.toContain("0007");
      }
  });
});

describe("doubtOf: every NeedsYouReason has words", () => {
  // Every reason, by a Record over the type: a reason added to NeedsYouReason fails the type check here and in
  // doubt.ts until it has words.
  const REASONS: Record<NeedsYouReason, true> = {
    ambiguous: true,
    "vendor-disagrees": true,
    clash: true,
    "tip?": true,
    "target-invalid": true,
    undone: true,
  };

  it.each(Object.keys(REASONS) as NeedsYouReason[])("%s", (reason) => {
    expect(doubtOf({ kind: 3, reason, row: ROW }, null, EURO).reason).toMatch(/^[A-Z].*[.?]$/);
  });
});
