// The bank's cash withdrawals as the Cash tabs should have them: what the import's step (import-cash-lines.ts) and the Cash
// page's card (cash-waiting.ts) both go by. It only reads.
//
// - The month tabs say which withdrawals there are, by their Category, as a month's cash does.
// - A month tab can show the bank's own text for a vendor, so only a vendor rule's name is taken over.
// - A card fee is known when a file of the bank's says it, and a round amount has none when the file names none. An amount
//   that isn't round, with no fee named, has something in it that nobody has said: its fee isn't known. Nor is one whose
//   file names a charge that the app doesn't read, such as one for a withdrawal abroad.

import { type BankWithdrawalRow, bankWithdrawals } from "../../shared/cash-book/allocate";
import { financeSheetsTarget } from "../../shared/finance-sheets/open";
import { WriteRefused } from "../../shared/write-path/run";
import type { CashLinesOn } from "../../tools/receipts-inbox/cash";
import { readTabs } from "./month-tabs";
import { rulesIn } from "./rules-in";
import type { ReadPorts, ReadWork } from "./work-ports";

/** The vendor of a withdrawal that no vendor rule names. */
export const NO_RULE = "Cash withdrawal";

/** Machines give whole notes, the smallest of €5. */
const NOTE_CENTS = 500;

/**
 * The card fee in an amount whose file names this one: 0 for none, null when it names a charge that the app doesn't read.
 * Null when it isn't known.
 */
export function feeSaid(amountCents: number, namedCents: number | null): number | null {
  if (namedCents === null || namedCents > 0) return namedCents;
  return amountCents % NOTE_CENTS === 0 ? 0 : null;
}

/** An import's own row, as far as its card fee goes (`ImportedRow`). */
interface CashRow {
  amountCents: number;
  cashFeeCents: number | null;
  cashFeeNotRead?: boolean;
}

/** The same for a cash withdrawal that an import adds. */
export const feeOfRow = ({ amountCents, cashFeeCents, cashFeeNotRead = false }: CashRow): number | null =>
  feeSaid(Math.abs(amountCents), cashFeeNotRead ? null : (cashFeeCents ?? 0));

/** Whether anything failed when a line's `N/A` isn't in: with no error, or a refusal, somebody changed the line meanwhile. */
export const hasFailed = (error: unknown): boolean =>
  error !== null && error !== undefined && !(error instanceof WriteRefused);

export interface WithdrawalsNow {
  on: CashLinesOn;
  /** Those of the open years. */
  withdrawals: BankWithdrawalRow[];
  /** Those whose date can't be read, or is of a year with no open sheet. */
  undated: BankWithdrawalRow[];
}

/** The withdrawals on the open years' month tabs as they are now. */
export async function withdrawalsNow({
  ports,
  program,
  targets,
}: Pick<ReadWork, "program"> & {
  ports: Pick<ReadPorts, "openSheets">;
  targets: Pick<ReadWork["targets"], "financeSheets" | "tool">;
}): Promise<WithdrawalsNow> {
  const on: CashLinesOn = {
    years: targets.financeSheets.flatMap(({ year }) => (year === null ? [] : [{ year }])),
    finance: financeSheetsTarget(program, { production: targets.tool.isProduction }),
    program,
  };
  const { monthTabs } = await readTabs(await ports.openSheets(on.finance));
  const { vendors } = await rulesIn(await ports.openSheets(targets.tool));
  const names = new Set(vendors.map((v) => v.vendor));
  const all = bankWithdrawals({ monthTabs, program }).map((w) => (names.has(w.vendor) ? w : { ...w, vendor: NO_RULE }));
  const isDated = ({ date }: BankWithdrawalRow): boolean => on.years.some(({ year }) => year === date?.year);
  return { on, withdrawals: all.filter(isDated), undated: all.filter((w) => !isDated(w)) };
}
