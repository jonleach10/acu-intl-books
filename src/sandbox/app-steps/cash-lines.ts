// Part of step 12: the bank import adds a withdrawal and its card fee to the Cash tab, and the month can be Done after it.

import type { MonthsView } from "../../app/api";
import { allocateCash, bankWithdrawals } from "../../shared/cash-book/allocate";
import { feesOnCashTab } from "../../shared/cash-book/fees";
import { CASH_COLUMNS, CASH_PAYMENT, CASH_TAB } from "../../shared/cash-book/layout";
import { readCashBook } from "../../shared/cash-book/read";
import { formatDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { parseMonthTab } from "../../shared/tabs";
import { type BankExport, withOnTop } from "../demo-data/bank-csv";
import { cashWithdrawal, germanAmount } from "../demo-data/bookings";
import type { FakePorts } from "../fakes/ports";
import { cell, type FakeSheets } from "../fakes/sheets";
import { copyOf, HOST, sandboxApp, TOKEN } from "./app";
import { bankFiles } from "./import";

export interface AppCashLinesSeam {
  /** What was done, and what came of it. */
  steps: { did: string; result: string }[];
  /** True when every part came out as it should. */
  ok: boolean;
  report: MarkdownReport;
}

const [WITHDRAWN, FEE] = [11_100, 440];

/**
 * On a copy of the demo as step 12 leaves it. The bank's next file has one withdrawal of today, a card fee inside its amount:
 * importing it adds a line for each to the Cash tab. Then all the cash there is gets spent, and the month is Done. Without
 * the fee's line its amount would be left over for good.
 */
export async function driveAppCashLines(
  withTool: Program & { testToolSpreadsheetId: string },
  from: FakePorts,
  financeSheetId: string,
  bank: BankExport,
  opts: { today: string; log: (line: string) => void },
): Promise<AppCashLinesSeam> {
  const ports = copyOf(withTool, from);
  const finance = ports.sheet(financeSheetId);
  const app = sandboxApp(withTool, ports, opts.log);
  const { preview, run } = await bankFiles(app, bank.fileName);
  const now = from.now();
  const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };

  const steps: AppCashLinesSeam["steps"] = [];
  let ok = true;
  const told = (did: string, result: string, wanted: string): void => {
    steps.push({ did, result });
    ok &&= result === wanted;
  };
  const cash = () => finance.tab(CASH_TAB).grid;
  const monthNow = async (): Promise<string> => {
    const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
    const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
    const view = (await (await app.request("/api/months", { headers: { host: HOST, cookie } })).json()) as MonthsView;
    const month = view.months.find((m) => parseMonthTab(m.tab)?.month === today.month);
    return month?.stateLabel ?? "no such month";
  };

  const booked = cashWithdrawal(today, -WITHDRAWN, "08:15:00");
  const bookingText = `${booked.bookingText} Entgelt Karteneinsatz: ${germanAmount(FEE)} EUR`;
  const text = withOnTop(bank, [{ ...booked, bookingText }]);
  const had = cash().length;
  const shown = await preview(text);
  const end = await run(text, shown.state === "ready" ? shown.digest : "");
  told(
    "Import a file with a withdrawal whose amount has a card fee in it",
    `${end}; ${cash().length - had} lines added to the Cash tab`,
    "finished, 1 kept, 1 imported, 1 months, 1 marked; 2 lines added to the Cash tab",
  );
  told("Its month, with the cash not spent yet", await monthNow(), "Waiting");

  const left = cashLeft(finance, withTool);
  const spent = Object.values(CASH_COLUMNS).map(() => cell(""));
  spent[CASH_COLUMNS.date] = cell(formatDate(today));
  spent[CASH_COLUMNS.vendor] = cell("Example Kiosk");
  spent[CASH_COLUMNS.amount] = cell(formatMoney(left));
  spent[CASH_COLUMNS.details] = cell(CASH_PAYMENT);
  spent[CASH_COLUMNS.receipt] = cell("Paper receipt in the cash box");
  cash().push(spent);
  told("Its month, once all the cash there is has been spent", await monthNow(), "Done");

  const report = new MarkdownReport()
    .heading(1, "Sandbox: cash withdrawals at the bank import")
    .paragraph(
      `${opts.today}. The app, on a copy of the demo as it is after step 12's run, so the rest of the cycle doesn't see it (Seam 1).`,
    )
    .table(
      ["What", "Result"],
      steps.map((s) => [s.did, s.result]),
    )
    .paragraph(`As it should be: ${ok ? "yes" : "NO"}.`);
  return { steps, ok, report };
}

/** The cash no payment has used, less the card fees the Cash tab names. */
function cashLeft(finance: FakeSheets, program: Program): number {
  const tabs = finance.tabs.map(({ title, grid }) => ({ title, cells: grid }));
  const monthTabs = tabs.filter((t) => parseMonthTab(t.title) !== null);
  const cashTabs = tabs.filter((t) => t.title === CASH_TAB);
  const lines = cashTabs.flatMap(({ cells }) => readCashBook(cells, program));
  const { feeOf } = feesOnCashTab(lines, bankWithdrawals({ monthTabs, program }));
  return allocateCash({ monthTabs, cashTabs, program, feeOf }).leftCents;
}
