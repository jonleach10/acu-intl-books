// The last step of a bank import: the cash withdrawals among the rows it has just imported get a line on their year's Cash
// tab, and so does the card fee inside each amount, as the bank's file names it. Which lines are missing, and the write, are
// cash.ts's: all of it is one Change. Here is what it goes by, and what it says. Only the app's import has it, a one-way door
// that a test holds.
//
// - Never an older withdrawal: those that aren't on the Cash tab are the Cash page's to show and the admin's to add
//   (cash-waiting.ts), and so are those that this step left out.
// - One whose file doesn't say what is in an amount that isn't round is left out (feeOfRow), and so is one that a line typed
//   by hand may be already (plan-withdrawals.ts), or whose bank line the preview noted as a possible duplicate, such as a
//   payment the bank gives again in other words. The run names each.
// - The import is in by now, record and all. So nothing that goes wrong here fails the run: it says so in a line, and the
//   error is kept as a problem that can be reported.
// - Nothing of the bank's file goes on the Cash tab, in the log or in a line but dates and amounts (cash-lines.ts).

import type { BankWithdrawalRow } from "../../shared/cash-book/allocate";
import { sameDate, takeFirst } from "../../shared/cash-book/fees";
import type { WithdrawalLinesPlan } from "../../shared/cash-book/plan-withdrawals";
import type { CalendarDate } from "../../shared/dates";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import type { StepContext } from "../../shared/run-steps";
import { adminOverwrite } from "../../shared/write-path/admin-overwrite";
import { addCashLines, checkCashLines } from "../../tools/receipts-inbox/cash";
import { feeOfRow, hasFailed, withdrawalsNow } from "./cash-lines";
import { isWithdrawalOf } from "./import-preview";
import type { AddedRow, CashLinesSteps, CashLinesWork } from "./import-run";
import { plural } from "./month-words";

export const CASH_LINES_STEP = "Adding cash withdrawals to the Cash tab";

const NONE_ADDED = "No cash withdrawal was added to the Cash tab.";
export const CASH_LINES_SAY = {
  allThere: "Every cash withdrawal in this file is on the Cash tab already.",
  lockLost: `This Mac may have lost the run lock. ${NONE_ADDED}`,
  failed: "Something went wrong, so the cash withdrawals in this file may not be on the Cash tab.",
  refused: (why: string) => `${NONE_ADDED} ${why}`,
  duplicate: (bank: string) =>
    `The withdrawal ${bank}, wasn't added to the Cash tab, because its bank line may be a duplicate. If it is one, ask support to correct the finance sheet.`,
  feeUnknown: (bank: string) =>
    `The withdrawal ${bank}, wasn't added to the Cash tab, because the file doesn't say how much of it was the card fee.`,
  feeUnknownOnTab: (date: string) =>
    `The card fee of the withdrawal of ${date} isn't known, so it isn't on the Cash tab. If the bank took one, ask support to add it.`,
  doubtful: (bank: string, line: string) =>
    `The withdrawal ${bank}, wasn't added to the Cash tab, because the tab has one ${line}, that may be the same.`,
  doubtfulFee: (bank: string, line: string) =>
    `The withdrawal ${bank}, wasn't added to the Cash tab, because the tab has a card fee ${line}, that may be its own.`,
  doubtfulFeeOnTab: (date: string, fee: string, line: string) =>
    `The card fee of the withdrawal of ${date}, ${fee}, wasn't added because the Cash tab has one ${line}, that may be the same, so look at both and ask support to correct the Cash tab.`,
  /** The last line when something was left out: where it is to be found. */
  waits: "What is missing waits on the Cash page.",
  /** In its place while the Cash page has no card for it. */
  askSupport: "Ask support to add what is missing.",
} as const;

/**
 * `hasCard`: whether the Cash page shows what this leaves out, so whether cash-card.ts has the card. Whoever connects the
 * step says so: read from there, the card's modules and the runs' would load each other in a circle.
 */
export const cashLinesWith =
  (hasCard: boolean): CashLinesSteps =>
  (work) =>
    !work.hasWithdrawal
      ? []
      : [
          {
            name: CASH_LINES_STEP,
            asksForLock: true,
            run: async (ctx) => {
              const isAllIn = await addMissing(work, ctx).catch((err: unknown) => {
                ctx.caught(err);
                ctx.line(CASH_LINES_SAY.failed);
                return false;
              });
              if (!isAllIn) ctx.line(hasCard ? CASH_LINES_SAY.waits : CASH_LINES_SAY.askSupport);
            },
          },
        ];

/** Adds what it can, and says whether that is all of it. */
async function addMissing(work: CashLinesWork, ctx: StepContext): Promise<boolean> {
  const { ports, program, lockLost } = work;
  const { on, withdrawals } = await withdrawalsNow(work);
  // Of the run's rows only the withdrawals: a shop payment of an older one's day and amount isn't it.
  const own = rowsAmong(withdrawals, work.imported().filter(isWithdrawalOf(program)));
  const checked = await checkCashLines(ports, on, {
    withdrawals,
    feeOf: (w) => own.get(w)?.feeCents ?? null,
    isAsked: (w) => own.get(w)?.mayBeDuplicate === false,
  });
  const none = (why: string): false => {
    ctx.line(why);
    return false;
  };
  if (!checked.ok) return none(CASH_LINES_SAY.refused(checked.why));
  const { plan } = checked.go;
  const duplicates = [...own].flatMap(([w, { mayBeDuplicate }]) => (mayBeDuplicate ? [w] : []));
  const { says, isLeftOut } = leftOut(plan, duplicates, program);
  for (const sentence of says) ctx.line(sentence);
  if (plan.add.length === 0) {
    if (says.length === 0) ctx.line(CASH_LINES_SAY.allThere);
    return !isLeftOut;
  }
  if (lockLost()) return none(CASH_LINES_SAY.lockLost);
  const added = await addCashLines(ports, on, checked.go, { overwrite: adminOverwrite(checked.seen) });
  if (added.is === "refused") return none(CASH_LINES_SAY.refused(added.why));
  ctx.count("cashLines", added.added);
  if (added.is === "done") {
    ctx.line(`${inWords(plan.add)} added`);
    if (added.missed !== undefined) {
      if (hasFailed(added.error)) ctx.caught(added.error);
      ctx.line(added.missed);
    }
    return !isLeftOut;
  }
  ctx.caught(added.error);
  if (added.added > 0) ctx.line(`${plural(added.added, "line")} added`);
  for (const left of added.left) ctx.line(left);
  return false;
}

/** A sentence for each that isn't added. `isLeftOut`: a withdrawal of them has no line at all. */
function leftOut(
  { feeUnknown, doubtful, doubtfulFees }: WithdrawalLinesPlan,
  duplicates: readonly BankWithdrawalRow[],
  program: Pick<Program, "moneyFormat" | "dateFormat">,
): { says: string[]; isLeftOut: boolean } {
  const day = (date: CalendarDate | null): string => formatDateFor(program, date!);
  const of = ({ date, amountCents }: { date: CalendarDate | null; amountCents: number }): string =>
    `${date === null ? "with no date that can be read" : `of ${day(date)}`}, ${formatMoneyFor(program, amountCents)}`;
  const says = [
    ...duplicates.map((w) => CASH_LINES_SAY.duplicate(of(w))),
    ...feeUnknown.map(({ withdrawal: w, isOnTab }) =>
      isOnTab ? CASH_LINES_SAY.feeUnknownOnTab(day(w.date)) : CASH_LINES_SAY.feeUnknown(of(w)),
    ),
    ...doubtful.map((d) => CASH_LINES_SAY.doubtful(of(d.withdrawal), of(d.line))),
    ...doubtfulFees.map(({ withdrawal: w, feeCents, line, isOnTab }) => {
      if (!isOnTab) return CASH_LINES_SAY.doubtfulFee(of(w), of(line));
      if (feeCents === null) return CASH_LINES_SAY.feeUnknownOnTab(day(w.date));
      return CASH_LINES_SAY.doubtfulFeeOnTab(day(w.date), formatMoneyFor(program, feeCents), of(line));
    }),
  ];
  const isAnyOff = [...feeUnknown, ...doubtfulFees].some((w) => !w.isOnTab);
  return { says, isLeftOut: duplicates.length + doubtful.length > 0 || isAnyOff };
}

/**
 * The run's own withdrawals (`imported`) among all there are, each with its card fee. The import adds its rows under the
 * month's others, so of two that look the same the lower one is the new one: both lists are gone through from their end.
 */
function rowsAmong(
  withdrawals: readonly BankWithdrawalRow[],
  imported: readonly AddedRow[],
): ReadonlyMap<BankWithdrawalRow, { feeCents: number | null; mayBeDuplicate: boolean }> {
  const open = [...imported].reverse();
  const own = new Map<BankWithdrawalRow, { feeCents: number | null; mayBeDuplicate: boolean }>();
  for (const w of [...withdrawals].reverse()) {
    const row = takeFirst(
      open,
      (r) => r.tab === w.tab && sameDate(r.date, w.date) && Math.abs(r.amountCents) === w.amountCents,
    );
    if (row === undefined) continue;
    own.set(w, { feeCents: feeOfRow(row), mayBeDuplicate: row.mayBeDuplicate });
  }
  return own;
}

/** "2 withdrawals and 1 card fee". */
function inWords(lines: WithdrawalLinesPlan["add"]): string {
  const count = (kind: (typeof lines)[number]["kind"], noun: string): string[] => {
    const n = lines.filter((l) => l.kind === kind).length;
    return n === 0 ? [] : [plural(n, noun)];
  };
  return [...count("withdrawal", "withdrawal"), ...count("fee", "card fee")].join(" and ");
}
