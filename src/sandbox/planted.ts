// Whether each planted case came out as planted (docs/sandbox.md, Demo data). Each check reads what the
// real run functions returned and what the fakes hold afterwards, and says in a line what it found. Pure.

import type { LineStatus, MonthStatusPlan } from "../app/server/month-status";
import { formatDate, tryParseDate } from "../shared/dates";
import { formatMoney, tryParseMoney } from "../shared/money";
import { findHeader } from "../shared/sheet-cells";
import type { RunResult as AmazonResult } from "../tools/amazon-receipts/run";
import type { CashBalance } from "../tools/cash-balance/balance";
import type { FillCategoriesResult } from "../tools/fill-categories/run";
import type { Manifest } from "../tools/receipts-inbox/manifest";
import type { NoReceiptMark } from "../tools/receipts-inbox/no-receipt";
import type { InboxRunResult } from "../tools/receipts-inbox/run";
import type { PlantedBooking, PlantedCase, PlantedCaseId } from "./demo-data/types";
import type { FakeInboxDrive } from "./fakes/drive";
import type { FakeMerge } from "./fakes/merge";
import type { FakeSheets } from "./fakes/sheets";
import { type FreeCheck, isWrong } from "./free-check";

/** What the run left, for the checks to read. */
export interface RunOutcomes {
  amazon: AmazonResult;
  merge: FakeMerge;
  /** The live `file` run. */
  file: InboxRunResult;
  marks: readonly NoReceiptMark[];
  cash: CashBalance;
  /** The manifest after the whole run. */
  manifest: Manifest;
  sheets: FakeSheets;
  drive: FakeInboxDrive;
  inboxId: string;
  /** The month status of the sheet after the run, as the app's months screen works it out. */
  status: MonthStatusPlan;
  /** Step 4's fill-categories run: the rows with an empty Category, and its decision for each. */
  categories: Pick<FillCategoriesResult, "decisions" | "empty">;
  /** Step 7's check on free reading, one per document of the inbox. */
  free: readonly FreeCheck[];
}

export interface CaseOutcome {
  id: PlantedCaseId;
  /** What the demo data plants it for. */
  expect: string;
  ok: boolean;
  /** What the run did with it, in a line. */
  got: string;
}

type Check = (c: PlantedCase, o: RunOutcomes) => { ok: boolean; got: string };

const CHECKS: Record<PlantedCaseId, Check> = {
  "ambiguous-match": (c, o) => {
    const doc = c.documents[0]!;
    const need = o.file.needsYou.find((n) => n.driveName === doc);
    const open = c.bank.every((b) => stillOpen(o, b));
    return {
      ok: need?.kind === "ambiguous" && need.candidates.length === 2 && open,
      got: need
        ? `${doc}: needs you (${need.kind}, ${need.candidates.length} rows); ${open ? "neither row has a receipt" : "a row was filled"}`
        : `${doc}: ${fileStateOf(o, doc)}`,
    };
  },
  // The row bought on the receipt's date is bank[0]; bank[1], bought the day after, stays open.
  "purchase-date-tie": (c, o) => {
    const doc = c.documents[0]!;
    const filed = o.file.filed.find((f) => f.driveName === doc);
    const [bought, other] = c.bank;
    const onBought =
      filed !== undefined &&
      bought !== undefined &&
      filed.row.dateText === bought.date &&
      filed.row.amountText === bought.amount &&
      filed.row.vendor === bought.vendor;
    const open = other !== undefined && stillOpen(o, other);
    return {
      ok: filed?.how === "purchase-date" && onBought && open,
      got: `${doc}: ${fileStateOf(o, doc)}${filed ? ` (${filed.how})` : ""}; ${open ? "the other row keeps no receipt" : "the other row was filled or is missing"}`,
    };
  },
  // Each scan pairs with the bank row at the same index (Drive name order and sheet order).
  "twin-receipts": (c, o) => {
    const each = c.documents.map((doc, i) => {
      const filed = o.file.filed.find((f) => f.driveName === doc);
      const b = c.bank[i];
      const onIt =
        filed !== undefined &&
        b !== undefined &&
        filed.row.dateText === b.date &&
        filed.row.amountText === b.amount &&
        filed.row.vendor === b.vendor;
      return {
        ok: filed?.how === "twin" && onIt,
        got: `${doc}: ${fileStateOf(o, doc)}${filed ? ` (${filed.how})` : ""}`,
      };
    });
    return {
      ok: each.length === 2 && c.bank.length === 2 && each.every((e) => e.ok),
      got: each.map((e) => e.got).join("; "),
    };
  },
  "transfer-vendor-disagrees": (c, o) => {
    const doc = c.documents[0]!;
    const need = o.file.needsYou.find((n) => n.driveName === doc);
    const b = c.bank[0];
    const onlyRow =
      need?.candidates.length === 1 &&
      b !== undefined &&
      need.candidates[0]!.dateText === b.date &&
      need.candidates[0]!.amountText === b.amount &&
      need.candidates[0]!.vendor === b.vendor;
    const open = b !== undefined && stillOpen(o, b);
    return {
      ok: need?.kind === "vendor-disagrees" && onlyRow && open && inInbox(o, doc),
      got: `${doc}: ${need ? `needs you (${need.kind}, ${need.candidates.length} row)` : fileStateOf(o, doc)}; ${open ? "the row keeps no receipt" : "the row was filled or is missing"}`,
    };
  },
  "waiting-receipt": (c, o) => {
    const doc = c.documents[0]!;
    const waiting = o.file.waiting.some((w) => w.driveName === doc);
    return { ok: waiting && inInbox(o, doc), got: `${doc}: ${fileStateOf(o, doc)}` };
  },
  "personal-card": (c, o) => {
    // Listed for a person, never moved or marked by `file` itself.
    const doc = c.documents[0]!;
    const entry = o.manifest.entries.find((e) => e.driveName === doc);
    const folder = folderOf(o, entry?.fileId);
    const ok =
      o.file.needsYou.some((n) => n.driveName === doc && n.kind === "personal-card?") &&
      entry !== undefined &&
      entry.personalCard === undefined &&
      entry.status !== "filed" &&
      inInbox(o, doc);
    return {
      ok,
      got: `${doc}: ${fileStateOf(o, doc)}, ${entry?.personalCard === undefined ? "no personalCard" : "personalCard set"}, in ${folder ?? "no folder"}`,
    };
  },
  "duplicate-scan": (c, o) => {
    const [kept, copy] = c.documents as [string, string];
    const keptEntry = o.manifest.entries.find((e) => e.driveName === kept);
    const left = o.file.duplicates.find((d) => d.driveName === copy);
    const ok = keptEntry?.status === "filed" && left?.keptAs === kept && inInbox(o, copy);
    return {
      ok,
      got: `${kept}: ${fileStateOf(o, kept)}; ${copy}: ${left ? `left out as a duplicate of ${left.keptAs}` : fileStateOf(o, copy)}${inInbox(o, copy) ? ", still in the inbox" : ""}`,
    };
  },
  // Each scan pairs with the bank row at the same index.
  "unreadable-scan": (c, o) => {
    const each = c.documents.map((doc, i) => {
      const need = o.file.needsYou.find((n) => n.driveName === doc);
      const booking = c.bank[i];
      const open = booking !== undefined && stillOpen(o, booking);
      return {
        ok: need?.kind === "unreadable" && open,
        got: `${doc}: ${need ? `needs you (${need.kind})` : fileStateOf(o, doc)}, ${open ? "its row keeps no receipt" : "its row was filled or is missing"}`,
      };
    });
    return {
      ok: each.length > 0 && c.documents.length === c.bank.length && each.every((e) => e.ok),
      got: each.map((e) => e.got).join("; "),
    };
  },
  "combined-invoices": (c, o) => {
    const filled = o.amazon.filled.find((f) => f.orderId === c.amazonOrders[0]);
    const merged = o.merge.calls.length === 1 && o.merge.calls[0]!.paths.length === 2;
    return {
      ok: filled?.case === "combined" && merged && rowMatches(filled.row.amountCents, c.bank[0]),
      got: filled
        ? `${filled.orderId}: filled (case ${filled.case}), ${o.merge.calls.map((m) => m.paths.length).join("+") || "no"} invoices merged, ${filled.file.name}`
        : `${c.amazonOrders[0]}: not filled`,
    };
  },
  "discount-split": (c, o) => {
    const filled = o.amazon.filled.find((f) => f.orderId === c.amazonOrders[0]);
    const items = filled?.items ?? [];
    const discount = items.reduce((s, i) => s + i.discountShareCents, 0);
    const net = items.reduce((s, i) => s + i.grossCents, 0) - discount;
    const ok = items.length > 1 && items.every((i) => i.discountShareCents > 0) && rowMatches(net, c.bank[0]);
    return {
      ok,
      got: filled
        ? `${filled.orderId}: ${items.length} items, discount ${formatMoney(discount)} shared as ${items.map((i) => formatMoney(i.discountShareCents)).join(" + ")}, net ${formatMoney(net)}`
        : `${c.amazonOrders[0]}: not filled`,
    };
  },
  refund: (c, o) => {
    const filled = o.amazon.filled.find((f) => f.orderId === c.amazonOrders[0] && f.case === "refund");
    return {
      ok: filled?.row.category === "refund" && rowMatches(filled.row.amountCents, c.bank[0]),
      got: filled
        ? `${filled.orderId}: credit note filed on the ${filled.row.category} row of ${formatMoney(filled.row.amountCents)} (case ${filled.case})`
        : `${c.amazonOrders[0]}: no refund filled`,
    };
  },
  "bank-fee": (c, o) => noReceiptCheck(c, o, "bank fee"),
  "cash-withdrawal": (c, o) => {
    const marked = noReceiptCheck(c, o, "cash withdrawal");
    const withdrawn = tryParseMoney(c.bank[0]?.amount ?? "");
    // The demo has a second withdrawal, cash-carry-over's: every withdrawal is paired, and this one is counted.
    const paired =
      o.cash.missingOnCashTab.length === 0 &&
      o.cash.missingOnMonthTabs.length === 0 &&
      withdrawn !== null &&
      o.cash.totals.withdrawnCents >= withdrawn;
    return {
      ok: marked.ok && paired,
      got: `${marked.got}; cash-balance ${paired ? "pairs it with the Cash tab" : "does not pair it"}`,
    };
  },
  "recent-no-receipt": (c, o) => {
    const line = lineOf(o, c.bank[0]);
    return {
      ok: line?.state === "waiting" && line.missingReceipt && !line.noCategory,
      got: line
        ? `${describe(c.bank[0]!)}: ${line.state}, no receipt, needs you from ${line.needsYouFrom ? formatDate(line.needsYouFrom) : "-"}`
        : `${describe(c.bank[0])}: no row`,
    };
  },
  "no-category": (c, o) => {
    const line = lineOf(o, c.bank[0]);
    return {
      ok: line?.state === "needs-you" && line.noCategory,
      got: line
        ? `${describe(c.bank[0]!)}: ${line.state}, ${line.noCategory ? "no Category" : "has a Category"}`
        : `${describe(c.bank[0])}: no row`,
    };
  },
  // The import leaves the Category empty; fill-categories pairs the row with its bank line and fills it from the
  // vendor's alias, and the sheet shows it after the run.
  "category-filled": (c, o) => {
    const b = c.bank[0];
    const empty = emptyCategoryOf(o, b);
    if (!empty) return { ok: false, got: `${describe(b)}: not among the rows with an empty Category` };
    const { row, decision } = empty;
    if (decision.status !== "fill")
      return { ok: false, got: `${describe(b)}: empty Category after the import; left for a person` };
    const shown =
      o.sheets.tabs.find((t) => t.title === row.tab)?.grid[row.rowIndex]?.[row.categoryCol]?.text.trim() ?? "";
    return {
      ok: decision.source === "vendor name" && decision.booking !== null && shown === decision.category,
      got:
        `${describe(b)}: empty Category after the import; filled ${decision.category} from the ${decision.source}, ` +
        `${decision.booking ? "paired with its bank line" : "with no bank line"}; the sheet shows ${shown || "no Category"}`,
    };
  },
  "exchange-with-rule": (c, o) => {
    const b = c.bank[0];
    const line = lineOf(o, b);
    const byImport = line !== null && !line.noCategory && emptyCategoryOf(o, b) === null;
    return {
      ok: byImport,
      got: line
        ? `${describe(b)}: ${byImport ? `the import gave it ${categoryText(o, b)}` : "no Category from the import"}`
        : `${describe(b)}: no row`,
    };
  },
  "exchange-without-rule": (c, o) => {
    const b = c.bank[0];
    const line = lineOf(o, b);
    const decision = emptyCategoryOf(o, b)?.decision;
    const left = decision?.status === "needs-you" && decision.booking?.kind === "currency-exchange";
    return {
      ok: left && line?.state === "needs-you" && line.noCategory,
      got: line
        ? `${describe(b)}: ${line.state}, ${line.noCategory ? "no Category" : `Category ${categoryText(o, b)}`}; fill-categories ${left ? "paired it with its bank line and left it for a person" : "did not leave it for a person"}`
        : `${describe(b)}: no row`,
    };
  },
  // Kind 10 takes the oldest cash first, so the month after the withdrawal has no gap, no payment is short, and
  // all the cash left in the year is the cash receipts still waiting in the inbox (cash-payment-record's).
  "cash-carry-over": (c, o) => {
    const booked = tryParseDate(c.bank[0]?.date ?? "");
    const next =
      booked && (booked.month === 12 ? { year: booked.year + 1, month: 1 } : { ...booked, month: booked.month + 1 });
    const nextMonth = next ? o.status.months.find((m) => m.year === next.year && m.month === next.month) : undefined;
    const gaps = o.status.months.flatMap((m) => m.gaps);
    const left = gaps.reduce((s, g) => s + g.leftCents, 0);
    const short = gaps.reduce((s, g) => s + g.shortCents, 0);
    const ok =
      nextMonth !== undefined && nextMonth.gaps.length === 0 && short === 0 && left === o.cash.totals.waitingCents;
    return {
      ok,
      got:
        `${describe(c.bank[0])}: ${nextMonth ? `${nextMonth.tab} ${nextMonth.gaps.length === 0 ? "has no cash gap" : "has a cash gap"}` : "no tab for the next month"}; ` +
        `cash left ${formatMoney(left)}, short ${formatMoney(short)}; cash receipts waiting ${formatMoney(o.cash.totals.waitingCents)}`,
    };
  },
  "invoice-proposal": (c, o) => proposalCheck(c, o, { options: 1, leftover: 1, unreadable: 1 }),
  "invoice-proposal-two-ways": (c, o) => proposalCheck(c, o, { options: 2, leftover: 0, unreadable: 0 }),
  "cash-payment-record": (c, o) => {
    const doc = c.documents[0]!;
    const cash = o.file.cash.some((w) => w.driveName === doc);
    const balanced = o.cash.totals.unaccountedCents === 0;
    return {
      ok: cash && inInbox(o, doc) && balanced,
      got: `${doc}: ${fileStateOf(o, doc)}; unaccounted cash ${formatMoney(o.cash.totals.unaccountedCents)}`,
    };
  },
  "whole-euro-total": (c, o) => readFreelyAndFiled(c, o),
  // The row of the receipt's vendor is bank[0]; bank[1], the other vendor's of the same amount and day, stays open.
  "same-amount-two-vendors": (c, o) => {
    const { ok, got } = readFreelyAndFiled(c, o);
    const open = c.bank[1] !== undefined && stillOpen(o, c.bank[1]);
    return {
      ok: ok && open,
      got: `${got}; ${open ? "the other vendor's row keeps no receipt" : "the other vendor's row was filled or is missing"}`,
    };
  },
  // The one row of its amount is another vendor's: free reading suggests no row, and `file` files it there all the same.
  "vendor-not-the-rows": (c, o) => {
    const doc = c.documents[0]!;
    const free = o.free.find((f) => f.driveName === doc);
    return {
      ok: free?.answer === "not-yet" && filedOn(o, doc, c.bank[0]),
      got: `${doc}: free reading ${freeSaid(free)}; ${fileStateOf(o, doc)}`,
    };
  },
  "invoice-with-iban": (c, o) => readFreelyAndFiled(c, o),
};

/** Free reading suggested the planted row, and `file` filed the document there. */
function readFreelyAndFiled(c: PlantedCase, o: RunOutcomes): { ok: boolean; got: string } {
  const doc = c.documents[0]!;
  const free = o.free.find((f) => f.driveName === doc);
  const filed = o.file.filed.find((f) => f.driveName === doc);
  const line = free?.best?.line;
  const sameRow = line !== undefined && filed?.row.tab === line.tab && filed.row.rowIndex === line.rowIndex;
  return {
    ok: free?.suggested === "right" && !isWrong(free) && sameRow && filedOn(o, doc, c.bank[0]),
    got: `${doc}: free reading ${freeSaid(free)}; ${fileStateOf(o, doc)}`,
  };
}

function freeSaid(free: FreeCheck | undefined): string {
  if (free === undefined || free.answer === null) return "had no text";
  if (free.answer !== "suggested") return `suggested no row (${free.answer})`;
  return isWrong(free) ? "suggested WRONGLY" : "suggested its row";
}

/** The live `file` run filed the document on the booking's row. */
function filedOn(o: RunOutcomes, doc: string, b: PlantedBooking | undefined): boolean {
  const row = o.file.filed.find((f) => f.driveName === doc)?.row;
  return b !== undefined && row?.dateText === b.date && row.amountText === b.amount && row.vendor === b.vendor;
}

export function checkPlanted(planted: readonly PlantedCase[], o: RunOutcomes): CaseOutcome[] {
  return planted.map((c) => ({ id: c.id, expect: c.expect, ...CHECKS[c.id](c, o) }));
}

/**
 * The Amazon run proposes `want.options` ways for the case's charges, each adding up to every charge, with as many
 * invoices left over and unreadable as planted, and fills none of the rows.
 */
function proposalCheck(
  c: PlantedCase,
  o: RunOutcomes,
  want: { options: number; leftover: number; unreadable: number },
): { ok: boolean; got: string } {
  const [order] = c.amazonOrders;
  const group = o.amazon.proposedCombinations.find((g) => g.orderIds.includes(order!));
  const empty = c.bank.map((b) => lineOf(o, b)).every((line) => line?.missingReceipt && line.noCategory);
  const open = empty && !o.amazon.filled.some((f) => f.orderId === order);
  const rows = open ? "no row filled" : "a row was filled or is missing";
  if (group?.outcome.kind !== "proposal")
    return {
      ok: false,
      got: `${order}: ${group ? `no proposal (${group.outcome.kind})` : "nothing proposed"}; ${rows}`,
    };

  const { options } = group.outcome;
  const adds = options.every((option) =>
    option.charges.every(
      (charge, i) =>
        rowMatches(charge.row.amountCents, c.bank[i]) &&
        charge.invoices.reduce((sum, d) => sum + (d.totalCents ?? 0), 0) === charge.row.amountCents,
    ),
  );
  const leftover = Math.max(...options.map((option) => option.leftover.length));
  return {
    ok:
      open &&
      adds &&
      group.charges.length === c.bank.length &&
      options.length === want.options &&
      leftover === want.leftover &&
      group.unreadable.length === want.unreadable,
    got:
      `${order}: ${options.length === 1 ? "1 way" : `${options.length} ways`} proposed for ` +
      `${group.charges.map((charge) => formatMoney(charge.row.amountCents)).join(" and ")}, ` +
      `${adds ? "to the cent" : "not to the cent"}; ${leftover} left over, ${group.unreadable.length} unreadable; ${rows}`,
  };
}

/** Each planted booking is marked N/A with the reason, and the sheet shows N/A in its Receipt cell. */
function noReceiptCheck(c: PlantedCase, o: RunOutcomes, reason: string): { ok: boolean; got: string } {
  const marks = c.bank.map((b) =>
    o.marks.find(
      (m) => m.dateText === b.date && m.vendor === b.vendor && m.amountText === b.amount && m.reason === reason,
    ),
  );
  const shown = marks.map((m) => (m ? receiptText(o.sheets, m.tab, m.rowIndex) : null));
  const ok = c.bank.length > 0 && marks.every(Boolean) && shown.every((s) => s === "N/A");
  return {
    ok,
    got: c.bank
      .map(
        (b, i) =>
          `${b.date} ${b.amount}: ${marks[i] ? `marked "${marks[i]!.reason}", Receipt ${shown[i] || "empty"}` : "not marked"}`,
      )
      .join("; "),
  };
}

function receiptText(sheets: FakeSheets, tab: string, rowIndex: number): string {
  const grid = sheets.tab(tab).grid;
  const { columns } = findHeader(
    grid.map((r) => r.map((cell) => cell.text)),
    ["Receipt"],
  );
  return grid[rowIndex]?.[columns.Receipt!]?.text ?? "";
}

function describe(b: PlantedBooking | undefined): string {
  return b ? `${b.date} ${b.amount}` : "no booking";
}

/** The booking's row as step 4 met it, with an empty Category, and its decision for it; null when it had one. */
function emptyCategoryOf(o: RunOutcomes, b: PlantedBooking | undefined) {
  const i = o.categories.empty.findIndex(
    (r) => r.dateText === b?.date && r.vendor === b.vendor && r.amountText === b.amount,
  );
  const [row, decision] = [o.categories.empty[i], o.categories.decisions[i]];
  return row && decision ? { row, decision } : null;
}

/** The month status of the booking's row: found on the sheet by date, vendor and amount, then by row in its tab. */
function lineOf(o: RunOutcomes, b: PlantedBooking | undefined): LineStatus | null {
  return sheetRowOf(o, b)?.line ?? null;
}

/** What the booking's Category cell shows after the run. */
function categoryText(o: RunOutcomes, b: PlantedBooking | undefined): string {
  return sheetRowOf(o, b)?.category || "no Category";
}

function sheetRowOf(o: RunOutcomes, b: PlantedBooking | undefined): { line: LineStatus; category: string } | null {
  if (!b) return null;
  for (const month of o.status.months) {
    const grid = o.sheets.tab(month.tab).grid;
    const { columns: col } = findHeader(
      grid.map((r) => r.map((cell) => cell.text)),
      ["Date", "Vendor", "Amount", "Category"],
    );
    const index = grid.findIndex(
      (r) => r[col.Date!]?.text === b.date && r[col.Vendor!]?.text === b.vendor && r[col.Amount!]?.text === b.amount,
    );
    const line = month.lines.find((l) => l.row === index + 1);
    if (index >= 0 && line) return { line, category: grid[index]![col.Category!]?.text.trim() ?? "" };
  }
  return null;
}

/** The booking's row has no receipt after the run: it is in the live file run's list of rows still without one. */
function stillOpen(o: RunOutcomes, b: PlantedBooking): boolean {
  return o.file.stillWithoutReceipt.some(
    (r) => r.dateText === b.date && r.vendor === b.vendor && r.amountText === b.amount,
  );
}

function rowMatches(cents: number, b: PlantedBooking | undefined): boolean {
  return b !== undefined && tryParseMoney(b.amount) === cents;
}

function inInbox(o: RunOutcomes, driveName: string): boolean {
  const entry = o.manifest.entries.find((e) => e.driveName === driveName);
  return o.drive.files.some((f) => f.id === entry?.fileId && f.folderId === o.inboxId);
}

function folderOf(o: RunOutcomes, fileId: string | undefined): string | null {
  const file = o.drive.files.find((f) => f.id === fileId);
  return file ? o.drive.folderName(file.folderId) : null;
}

/** Where the live `file` run put a document, in words. */
function fileStateOf(o: RunOutcomes, driveName: string): string {
  const f = o.file;
  const filed = f.filed.find((x) => x.driveName === driveName);
  if (filed) return `filed on ${filed.row.tab} row ${filed.row.rowIndex + 1}`;
  if (f.waiting.some((x) => x.driveName === driveName)) return "waiting for its bank row";
  if (f.cash.some((x) => x.driveName === driveName)) return "paid in cash, left in the inbox";
  const need = f.needsYou.find((x) => x.driveName === driveName);
  if (need) return `needs you (${need.kind})`;
  if (f.duplicates.some((x) => x.driveName === driveName)) return "left out as a duplicate";
  const entry = o.manifest.entries.find((e) => e.driveName === driveName);
  return entry?.status === "filed" ? "filed" : "not decided";
}
