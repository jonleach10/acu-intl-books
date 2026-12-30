// The Missing Receipt Form's card as the server gives it, for the tests of its screen. Made-up data only.

import type { FormCard, FormFiled, FormLineName, PreparedForm } from "../../src/app/api";

export const FILED_SAYS = "Filed the Missing Receipt Form on the payment. Made by Example Program.";
export const OVER_LIMIT =
  "This payment is over the €100.00 limit for a Missing Receipt Form, so the vendor's receipt is needed.";
export const CHANGED = "Something about this bank line changed since you looked. Read the page again.";
export const CANT_PRINT = 'The form can\'t print "☕", which is in Purpose. Write it another way.';
export const HALF_FILED = "Filing this form stopped half way. The app couldn't reach Google.";

export const formCard = (vendor: string, over: Partial<FormCard> = {}): FormCard => ({
  filesTo: `Files to: ${vendor}, 03.10.2026, €24.90, October`,
  fixed: {
    purchasedFrom: `${vendor} (EXAMPLE 123)`,
    date: "02.10.2026",
    amount: "€24.90",
    signer: "Alex Example",
    signedOn: "10.11.2026",
  },
  asksPayment: null,
  paidBy: "card",
  attendees: "",
  says: [],
  mark: `mark-${vendor}`,
  ...over,
});

/** The server's answer about a line named as `bankLine` in month-items.ts names it. */
export const prepared = (vendor: string, over: Partial<FormCard> = {}): PreparedForm => ({
  line: lineNamed(vendor),
  card: formCard(vendor, over),
  why: null,
});

export const noForm = (vendor: string, why = OVER_LIMIT): PreparedForm => ({
  line: lineNamed(vendor),
  card: null,
  why,
});

export const lineNamed = (vendor: string): FormLineName => ({ year: 2026, key: `row:${vendor}` });

export const filed = (change: string, over: Partial<FormFiled> = {}): FormFiled => ({
  says: FILED_SAYS,
  change,
  warnings: [],
  ...over,
});
