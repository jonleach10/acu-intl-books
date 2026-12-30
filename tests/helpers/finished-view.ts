// A made-up 2025, finished, as GET /api/years/2025 gives it, for the tests of its screens.

import type { FinishedLine, FinishedYear, FinishedYearView } from "../../src/app/api";
import { bankLine } from "./month-items";

export const YEAR: FinishedYear = { year: 2025, finishedOn: "20.02.2026", canOpen: false, opened: null };

export const finishedLine = (over: Partial<FinishedLine> & { vendor: string }): FinishedLine => ({
  ...bankLine({ amount: "€22.20", ...over, tab: "(3) March 2025", date: over.date ?? "07.03.2025" }),
  tag: over.tag ?? "",
});

export const LINES: FinishedLine[] = [
  finishedLine({ vendor: "Example Bus", category: "Travel", tag: "Excursion" }),
  finishedLine({ vendor: "Example Post", receipt: { kind: "other" } }),
  finishedLine({ vendor: "Example Cafe", category: "", receipt: { kind: "none" } }),
  finishedLine({ vendor: "Demo Bank", category: "Bank Fees", receipt: { kind: "not-needed" } }),
];

export const yearView = (over: Partial<FinishedYearView> = {}): FinishedYearView => ({
  ...YEAR,
  sheet: "test copy",
  readOn: "10.11.2026",
  months: [
    { key: "2025-01", name: "January 2025", lines: [] },
    { key: "2025-03", name: "March 2025", lines: LINES },
    { key: "2025-04", name: "April 2025", lines: LINES.slice(0, 1) },
  ],
  ...over,
});
