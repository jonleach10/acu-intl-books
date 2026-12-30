// Cash withdrawals of October that aren't on the Cash tab, for the scenes of the Cash page's card: one whose card fee a bank
// file in Drive says, one whose fee no file says, and one that a line typed two days earlier, without its fee, may be. Made up.

import { CASH_COLUMNS, CASH_TAB } from "../../shared/cash-book/layout";
import { readCashAmount } from "../../shared/cash-book/read";
import { bankStatementsPath, resolveDriveTarget } from "../../shared/config";
import { parseDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import type { Program } from "../../shared/program";
import { bankCsv } from "../demo-data/bank-csv";
import { cashWithdrawal, germanAmount } from "../demo-data/bookings";
import type { FakePorts } from "../fakes/ports";
import { cell, type FakeSheets } from "../fakes/sheets";

const MONTH = "(10) October 2026";
const ATM = "Musterbank Geldautomat";
const FEE = 440;
/** `inFile`: a bank file in Drive has it, and names its card fee. */
const WITHDRAWN = [
  { date: "07.10.2026", cents: 5550, inFile: true },
  { date: "14.10.2026", cents: 6660, inFile: false },
  { date: "21.10.2026", cents: 8880, inFile: true },
] as const;
const TYPED = { date: "19.10.2026", cents: 8440 };

export function plantCashWaiting(
  ports: FakePorts,
  finance: FakeSheets,
  program: Program,
  { account }: { account: string },
): void {
  const { grid } = finance.tab(MONTH);
  for (const { date, cents } of WITHDRAWN)
    // Date, Vendor, Amount, Category, Tag, Details, Receipt, Reference.
    grid.push([date, ATM, formatMoney(cents), "CASH WITHDRAW", "", "", "N/A", ""].map((text) => cell(text)));

  const cash = finance.tab(CASH_TAB).grid;
  const before = readCashAmount(cash.at(-1)?.[CASH_COLUMNS.balance]);
  if (typeof before !== "number") throw new Error("The demo's Cash tab ends with no balance");
  const [amount, balance] = [formatMoney(TYPED.cents), formatMoney(before + TYPED.cents)];
  cash.push([TYPED.date, ATM, amount, "CASH WITHDRAW", "", balance, ""].map((text) => cell(text)));

  const bookings = WITHDRAWN.filter((w) => w.inFile).map(({ date, cents }) => {
    const booking = cashWithdrawal(parseDate(date), -cents, "08:15:00");
    return { ...booking, bookingText: `${booking.bookingText} Entgelt Karteneinsatz: ${germanAmount(FEE)} EUR` };
  });
  const path = bankStatementsPath(program, resolveDriveTarget(program, {}), 2026, program.bankStatementsFolder!);
  const text = new TextEncoder().encode(bankCsv(account, bookings));
  ports.drive.putFile(ports.drive.addPath(path), "demo-october.csv", text, "text/csv");
}
