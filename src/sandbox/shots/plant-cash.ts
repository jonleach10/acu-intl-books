// The cash payments a scene has beside the demo's own, which leave €76.60 of September's cash: one that leaves some of it
// and has no receipt, one that takes more than is there, and one that takes all of it and has no receipt. Then those that a
// cash receipt may belong to: one line, two of them, another shop's that has its receipt, and its own that has. Made up.

import { CASH_COLUMNS, CASH_PAYMENT, CASH_TAB } from "../../shared/cash-book/layout";
import { formatMoney, parseMoney } from "../../shared/money";
import { cell, type FakeSheets } from "../fakes/sheets";

type Payment = [date: string, vendor: string, amount: string, receipt: string];

/** By the setup's name. */
const PAYMENTS: Readonly<Record<string, Payment[]>> = {
  "receipts-cash": [["28.09.2026", "Beispiel Bäckerei", "€12.90", ""]],
  "cash-over": [["28.09.2026", "Muster Wochenmarkt", "€88.90", "Paper receipt"]],
  "cash-no-receipt": [["28.09.2026", "Beispiel Bäckerei", "€76.60", ""]],
  "receipts-cash-there": [["12.10.2026", "BEISPIEL BÄCKEREI", "€8.88", ""]],
  "receipts-cash-another": [["13.10.2026", "Bäckerei am Musterplatz", "€8.88", "Paper receipt"]],
  "receipts-cash-choice": [
    ["12.10.2026", "Bäckerei am Musterplatz", "€8.88", ""],
    ["14.10.2026", "Beispiel Bäckerei", "€8.88", ""],
  ],
  "receipts-cash-copy": [["12.10.2026", "Beispiel Bäckerei", "€8.88", "Paper receipt"]],
};

/** Each has its running balance, as the lines above it: a new line can't count from one without. */
export function plantCash(setup: string, finance: FakeSheets): void {
  const { grid } = finance.tab(CASH_TAB);
  for (const [date, vendor, amount, receipt] of PAYMENTS[setup] ?? []) {
    const balance = formatMoney(parseMoney(grid.at(-1)![CASH_COLUMNS.balance]!.text) - parseMoney(amount));
    grid.push([date, vendor, amount, "", CASH_PAYMENT, balance, receipt].map((text) => cell(text)));
  }
}
