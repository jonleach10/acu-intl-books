// The Cash page's card: the bank's cash withdrawals that aren't on the Cash tab, and the admin's click that adds the ones they
// chose, all as one single action and one Change. Its place is cash-card.ts, a one-way door that a test holds.
//
// - A card fee is known when an export kept in Drive says it (line-bookings.ts). Where none does, the admin says how much was
//   cash, and the rest is the fee.
// - One that a line on the tab may be already, or whose card fee may be there, is shown beside that line. Adding it says that
//   the line is another's.
// - The click reads it all again, and goes on only while the digest is the one the admin saw: of the withdrawals, their fees
//   and each Cash tab's end. What it would then write is held against what the card showed for the chosen ones, line by line.
// - No answer names a tab's row or anything of the bank's text: dates and amounts only.

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { BankWithdrawalRow } from "../../shared/cash-book/allocate";
import type { NamedWithdrawal, WithdrawalLinesPlan } from "../../shared/cash-book/plan-withdrawals";
import type { CalendarDate } from "../../shared/dates";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import { RULE_BOOK_TABS } from "../../shared/rules/load";
import { becameOf, linesAddedBy } from "../../shared/undo/cash-lines";
import {
  type AddedLines,
  addCashLines,
  checkCashLines,
  WHY_LINES,
  type WorkedLines,
} from "../../tools/receipts-inbox/cash";
import type { CashAddBody, CashWaiting, CashWaitingLine } from "../api";
import type { CashAddAnswer, CashCard } from "./cash-card";
import { feeSaid, hasFailed, withdrawalsNow, type WithdrawalsNow } from "./cash-lines";
import { LineBookings } from "./line-bookings";
import { monthAndYear } from "./month-words";
import type { Click } from "./problems";
import { type ActionApp, singleAction } from "./single-action";
import { told } from "./told";
import { readGroups } from "./undo";
import { type ReadWork, type Refusal, sentences } from "./work-ports";

const ADDING: Click = "Adding cash withdrawals";
export const CASH_WAITING_SAYS = {
  notAnAsk: "That isn't something the app can add to the Cash tab.",
  changed: "The cash withdrawals or the Cash tab changed since you looked. Check them, then add them again.",
  notAsShown:
    "What would go on the Cash tab isn't what this page shows, so nothing was added. Click Read Again, then add them again. Call support if it keeps happening.",
  notTheCash: (date: string, most: string) =>
    `The cash in the withdrawal of ${date} has to be more than nothing, and at most ${most}.`,
  feeMayBeThere: (date: string) =>
    `The withdrawal of ${date} wasn't added, because the Cash tab has a card fee of that amount that may be its own. Call support.`,
  halfAdded: "Adding the cash withdrawals stopped half way.",
  noDate: (amount: string, month: string) =>
    `A withdrawal of ${amount} in ${month} can't go on the Cash tab, because its date can't be right. Ask support to correct it.`,
  /** `bank`: "20.10.2026, €55.50". `fee`: null when no bank file says it. */
  feeMissing: (bank: string, fee: string | null) =>
    `The withdrawal of ${bank}, is on the Cash tab without its card fee${fee === null ? "" : ` of ${fee}`}, so the balance may be too high. Ask support to add it.`,
  feeUnsure: (bank: string, fee: string) =>
    `The withdrawal of ${bank}, is on the Cash tab, but its card fee may be missing: the tab has one of ${fee}, that may be its own. Ask support to look at both.`,
  stoppedShort: (bank: string) =>
    `The withdrawal of ${bank}, is on the Cash tab, but the app stopped before it was done with it: N/A is missing under Receipt. Ask support to add it.`,
  filesUnread: "Not every bank file could be read, so a card fee may be missing here. To try again, click Read Again.",
} as const;

/** A `CashCard` for an app: keep one, since it reads each bank export once. */
export function cashCard(): CashCard {
  const bookings = new LineBookings();
  return {
    read: async (work) => {
      const { shown, blankReceipt } = await lookAt(work, bookings);
      const stopped = await stoppedShort(work, blankReceipt);
      return stopped.length === 0 || shown.state !== "ready"
        ? shown
        : { ...shown, notes: [...stopped, ...shown.notes] };
    },
    add: (app, body) => add(app, bookings, body),
  };
}

type CardWork = Parameters<CashCard["read"]>[0];
type Ready = Extract<CashWaiting, { state: "ready" }>;

/** What waits, for the screen, and for a click the withdrawal behind each of its lines. */
interface Look {
  shown: CashWaiting;
  now: WithdrawalsNow;
  fees: ReadonlyMap<BankWithdrawalRow, number | null>;
  byId: ReadonlyMap<string, BankWithdrawalRow>;
  ends: WorkedLines["ends"];
  blankReceipt: BlankReceipt;
}

type BlankReceipt = WithdrawalLinesPlan["blankReceipt"];

/**
 * A sentence for each withdrawal whose line the app added and never finished: it stopped before `N/A` was under Receipt. The
 * line is the withdrawal's own all the same. A line that a person typed may have nothing there either, so it is the log
 * that tells the two apart, read only when a line looks like one. Without the log nothing is said of them.
 */
async function stoppedShort({ ports, program, targets }: CardWork, blank: BlankReceipt): Promise<string[]> {
  if (blank.length === 0) return [];
  try {
    const { changes } = await readGroups(ports, program, targets, { everyOpenYear: true });
    // One that the log knows never landed isn't there: a person typed the line that is.
    const added = new Set(
      [...changes.values()]
        .filter((c) => c.why === WHY_LINES && c.undoneBy.length === 0)
        .flatMap((c) => linesAddedBy(c).filter((at) => becameOf(c, at) !== "never in"))
        .map(({ tab, row }) => `${tab}|${row}`),
    );
    const short = blank.filter(({ withdrawal, row }) => added.has(`Cash ${withdrawal.date!.year}|${row}`));
    const words = short.map(({ withdrawal: { date, amountCents } }) =>
      CASH_WAITING_SAYS.stoppedShort(`${formatDateFor(program, date!)}, ${formatMoneyFor(program, amountCents)}`),
    );
    return [...new Set(words)];
  } catch {
    return [];
  }
}

/** What the card shows, with what each line rests on. */
export async function lookAt(work: CardWork, bookings: LineBookings): Promise<Look> {
  const now = await withdrawalsNow(work);
  const { on, withdrawals, undated } = now;
  const { fees, isWhole } = await bookings.feesOf(withdrawals, work);
  const checked = await checkCashLines(work.ports, on, { withdrawals, feeOf: (w) => fees.get(w) ?? null });
  if (!checked.ok)
    return { shown: { state: "refused", why: checked.why }, now, fees, byId: new Map(), ends: [], blankReceipt: [] };

  const { program } = work;
  const { plan, ends } = checked.go;
  const rowOf = new Map(withdrawals.map((w) => [`${w.tab}|${w.row}`, w]));
  const behind = ({ tab, row }: NamedWithdrawal): BankWithdrawalRow => rowOf.get(`${tab}|${row}`)!;
  const waits: Waits[] = [
    ...plan.add.flatMap((line) =>
      line.kind === "withdrawal" ? [{ w: behind(line.withdrawal), feeOnTabCents: line.feeOnTabCents }] : [],
    ),
    ...plan.feeUnknown.flatMap((u) => (u.isOnTab ? [] : [{ w: behind(u.withdrawal) }])),
    ...plan.doubtful.map((d) => ({ w: behind(d.withdrawal), mayBe: { is: "withdrawal" as const, ...d.line } })),
    ...plan.doubtfulFees.flatMap((d) =>
      d.isOnTab ? [] : [{ w: behind(d.withdrawal), mayBe: { is: "fee" as const, ...d.line } }],
    ),
  ];
  const place = new Map(withdrawals.map((w, i) => [w, i]));
  waits.sort((a, b) => dayOf(a.w) - dayOf(b.w) || place.get(a.w)! - place.get(b.w)!);
  // The bank can give one payment twice, in other words. Of those that look the same one needs no word, and none does once one
  // is on the tab or may be. The import leaves such a row out and sends the admin here.
  const open = new Set(waits.flatMap((l) => (l.mayBe ? [] : [l.w])));
  const alike = ({ date, amountCents }: BankWithdrawalRow): string =>
    `${date!.year}-${date!.month}-${date!.day}-${amountCents}`;
  const told = new Set(withdrawals.filter((w) => !open.has(w)).map(alike));
  for (const l of waits.filter(({ w }) => open.has(w))) {
    if (told.has(alike(l.w))) l.mayBe = { is: "same", date: l.w.date, amountCents: l.w.amountCents };
    told.add(alike(l.w));
  }

  const byId = new Map<string, BankWithdrawalRow>();
  const lines = waits.map((waiting) => {
    const { w } = waiting;
    const id = idFor(w, byId);
    byId.set(id, w);
    return lineOf(program, id, waiting, fees.get(w) ?? null);
  });
  const balances = ends.map(({ year, balanceCents }) => ({ year, cents: balanceCents }));
  const money = (cents: number): string => formatMoneyFor(program, cents);
  const dated = (date: CalendarDate, cents: number): string => `${formatDateFor(program, date)}, ${money(cents)}`;
  // One that is round and has no fee named may well have none.
  const hasFee = ({ amountCents }: NamedWithdrawal, feeCents: number | null): boolean =>
    feeCents !== null || feeSaid(amountCents, 0) === null;
  // Typed with the bank's whole amount.
  const feeMissing = ({ date, amountCents }: NamedWithdrawal, fee: string | null): string =>
    CASH_WAITING_SAYS.feeMissing(dated(date!, amountCents), fee);
  const notes = [
    ...plan.add.flatMap((l) =>
      l.kind === "fee" && l.withdrawalRow !== null ? [feeMissing(l.withdrawal, money(l.amountCents))] : [],
    ),
    ...plan.feeUnknown
      .filter((u) => u.isOnTab && hasFee(u.withdrawal, null))
      .map((u) => feeMissing(u.withdrawal, null)),
    ...plan.doubtfulFees
      .filter((d) => d.isOnTab && hasFee(d.withdrawal, d.feeCents))
      .map(({ withdrawal: w, line }) => {
        const tabs = line.date === null ? money(line.amountCents) : dated(line.date, line.amountCents);
        return CASH_WAITING_SAYS.feeUnsure(dated(w.date!, w.amountCents), tabs);
      }),
    ...undated.map((w) => CASH_WAITING_SAYS.noDate(money(w.amountCents), monthAndYear(w))),
    ...(isWhole || lines.every((l) => l.split !== null) ? [] : [CASH_WAITING_SAYS.filesUnread]),
  ];
  const digest = createHash("sha256")
    .update(JSON.stringify([lines, ends]))
    .digest("hex");
  const { prefix, suffix, group, decimal } = program.moneyFormat;
  const shown: Ready = {
    ...{ state: "ready", lines, balances, notes },
    money: { prefix, suffix, group, decimal },
    digest,
  };
  return { shown, now, fees, byId, ends, blankReceipt: plan.blankReceipt };
}

interface Waits {
  w: BankWithdrawalRow;
  /** As the plan's line has it. */
  feeOnTabCents?: number | null;
  mayBe?: { is: "withdrawal" | "fee" | "same"; date: CalendarDate | null; amountCents: number };
}

const dayOf = ({ date }: BankWithdrawalRow): number => date!.year * 10_000 + date!.month * 100 + date!.day;

/** By what the bank says of it, so that it names the same one after others are added; of equal ones each has a number. */
function idFor({ date, amountCents }: BankWithdrawalRow, taken: ReadonlyMap<string, unknown>): string {
  const { year, month, day } = date!;
  const of = `${year}-${month}-${day}-${amountCents}`;
  let n = 1;
  while (taken.has(`${of}-${n}`)) n++;
  return `${of}-${n}`;
}

function lineOf(program: Program, id: string, waiting: Waits, inFile: number | null): CashWaitingLine {
  const { w, feeOnTabCents = null, mayBe } = waiting;
  const { date, amountCents } = w;
  const money = (cents: number): string => formatMoneyFor(program, cents);
  // The tab's fee stands when the bank's file says another: a second line would count a fee twice.
  const feeCents = feeOnTabCents ?? inFile;
  const isFeeThere = feeOnTabCents !== null;
  return {
    id,
    date: formatDateFor(program, date!),
    year: date!.year,
    amount: money(amountCents),
    amountCents,
    split:
      feeCents === null ? null : { cash: money(amountCents - feeCents), fee: feeCents === 0 ? null : money(feeCents) },
    addsCents: feeCents === null ? null : isFeeThere ? amountCents : amountCents - feeCents,
    isFeeThere,
    mayBe:
      mayBe === undefined
        ? null
        : {
            is: mayBe.is,
            date: mayBe.date === null ? null : formatDateFor(program, mayBe.date),
            amount: money(mayBe.amountCents),
          },
  };
}

interface Checked {
  on: WithdrawalsNow["on"];
  worked: WorkedLines;
}

async function add(app: ActionApp, bookings: LineBookings, body: unknown): Promise<CashAddAnswer> {
  const asked = askIn(body);
  if (asked === null) return { status: 400, body: { error: CASH_WAITING_SAYS.notAnAsk } };
  let logged = 0;
  const result = await singleAction<Checked, { added: AddedLines; plan: WorkedLines["plan"] }>(app, {
    why: "The admin added cash withdrawals to the Cash tab",
    click: ADDING,
    opens: RULE_BOOK_TABS,
    check: (work) => check(work, bookings, asked),
    write: async ({ ports, overwrite }, { on, worked }) => {
      const added = await addCashLines(ports, on, worked, { overwrite });
      logged = ports.rowsLogged();
      return { added, plan: worked.plan };
    },
  });
  if (result.status !== 200) {
    // The cells that changed hold the sheet's own text, so they never go out.
    if ("changed" in result.body) return { status: 409, body: { error: CASH_WAITING_SAYS.changed } };
    const { error, problemId } = result.body as { error: string; problemId?: string };
    return { status: result.status, body: { error, ...(problemId === undefined ? {} : { problemId }) } };
  }
  const { added, plan } = result.value;
  const kept = (what: string, error: unknown): string => {
    const program = app.settings.latest();
    app.dropPorts(program);
    const { id } = app.problems.clickFailed(error, ADDING, { logged, program });
    app.opts.log(`POST /api/cash/withdrawals: ${what}: ${app.problems.forLog(id, error)}`);
    return id;
  };
  switch (added.is) {
    case "refused":
      return { status: 409, body: { error: added.why } };
    case "part": {
      const problemId = kept("it stopped half way", added.error);
      const error = [sentences(CASH_WAITING_SAYS.halfAdded, told(added.error, "")), ...added.left].join(" ");
      return { status: 502, body: { error, problemId, ...(added.change === null ? {} : { change: added.change }) } };
    }
    case "done": {
      const count = (kind: "withdrawal" | "fee"): number => plan.add.filter((l) => l.kind === kind).length;
      const { change, missed, error } = added;
      const problemId = missed !== undefined && hasFailed(error) ? kept("no N/A", error) : undefined;
      return {
        status: 200,
        body: {
          ...{ withdrawals: count("withdrawal"), fees: count("fee"), change },
          ...(missed === undefined ? {} : { missed }),
          ...(problemId === undefined ? {} : { problemId }),
        },
      };
    }
  }
}

const lineKey = (kind: "withdrawal" | "fee", { tab, row }: Pick<BankWithdrawalRow, "tab" | "row">, cents: number) =>
  `${kind}|${tab}|${row}|${cents}`;

/** Reads it all again, and plans the chosen ones alone. It refuses when that isn't what the card showed for them. */
async function check(
  work: ReadWork,
  bookings: LineBookings,
  asked: CashAddBody,
): Promise<
  { go: Checked; seen: Extract<Awaited<ReturnType<typeof checkCashLines>>, { ok: true }>["seen"] } | { refuse: Refusal }
> {
  const { shown, now, fees, byId, ends } = await lookAt(work, bookings);
  if (shown.state === "refused") return refused(422, shown.why);
  if (shown.digest !== asked.digest) return refused(409, CASH_WAITING_SAYS.changed);
  const lineAt = new Map(shown.lines.map((l) => [l.id, l]));
  /** The card fee of each that is chosen, and whether the admin was shown a line that may be it. */
  const chosen = new Map<BankWithdrawalRow, { feeCents: number | null; wasAsked: boolean }>();
  for (const { id, cashCents } of asked.lines) {
    const [line, w] = [lineAt.get(id), byId.get(id)];
    if (line === undefined || w === undefined) return refused(409, CASH_WAITING_SAYS.changed);
    let feeCents = fees.get(w) ?? null;
    if (line.split === null) {
      if (cashCents === undefined || cashCents <= 0 || cashCents > w.amountCents)
        return refused(422, CASH_WAITING_SAYS.notTheCash(line.date, line.amount));
      feeCents = w.amountCents - cashCents;
    }
    chosen.set(w, { feeCents, wasAsked: line.mayBe !== null && line.mayBe.is !== "same" });
  }
  const { on, withdrawals } = now;
  /** What the card showed that adding them does. */
  const promised = asked.lines.flatMap(({ id }) => {
    const [line, w] = [lineAt.get(id)!, byId.get(id)!];
    const { feeCents } = chosen.get(w)!;
    return [
      lineKey("withdrawal", w, w.amountCents),
      ...(line.isFeeThere || !feeCents ? [] : [lineKey("fee", w, feeCents)]),
    ];
  });
  const checked = await checkCashLines(work.ports, on, {
    withdrawals,
    feeOf: (w) => (chosen.has(w) ? chosen.get(w)!.feeCents : (fees.get(w) ?? null)),
    isAsked: (w) => chosen.has(w),
    isAnother: (w) => chosen.get(w)?.wasAsked ?? false,
  });
  if (!checked.ok) return refused(422, checked.why);
  // With the card fee the admin gave, a fee line that wasn't shown may be its own: nothing goes in twice without a word.
  const [held] = [...checked.go.plan.doubtfulFees, ...checked.go.plan.doubtful];
  if (held !== undefined)
    return refused(422, CASH_WAITING_SAYS.feeMayBeThere(formatDateFor(work.program, held.withdrawal.date!)));
  // The same lines onto the same end of each tab give the balance that the card showed.
  const adds = checked.go.plan.add.map((l) => lineKey(l.kind, l.withdrawal, l.amountCents));
  if (!isDeepStrictEqual(adds.sort(), promised.sort()) || !isDeepStrictEqual(checked.go.ends, ends))
    return refused(409, CASH_WAITING_SAYS.notAsShown);
  return { go: { on, worked: checked.go }, seen: checked.seen };
}

function askIn(body: unknown): CashAddBody | null {
  if (typeof body !== "object" || body === null) return null;
  const { digest, lines } = body as Record<string, unknown>;
  if (typeof digest !== "string" || !Array.isArray(lines) || lines.length === 0) return null;
  const isLine = (line: unknown): line is CashAddBody["lines"][number] => {
    if (typeof line !== "object" || line === null) return false;
    const { id, cashCents } = line as Record<string, unknown>;
    return typeof id === "string" && (cashCents === undefined || Number.isInteger(cashCents));
  };
  const isOnce = new Set(lines.map((l: { id?: unknown } | null) => l?.id)).size === lines.length;
  return lines.every(isLine) && isOnce ? { digest, lines } : null;
}

const refused = (status: Refusal["status"], error: string): { refuse: Refusal } => ({
  refuse: { status, body: { error } },
});
