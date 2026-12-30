// Which proposals of the rule (sum-proposals.ts) become needs-attention items after a run, and which open items are over.
// Pure: it stores nothing and stamps no time. A charge that still needs a receipt gets an item when one to five sets of
// invoices add up to its group, and the run gets a line saying why when none is proposed.
//
// An item is known by its bank line and by its own charge and that charge's invoices, never by what else is in its group:
// the group changes with other rows, and a proposal somebody said no to must stay away while its invoices are the same.
// What the item holds is the group, though, so an open item whose group is another now is closed and raised again.
//
// Only a run that saw the whole group can propose. A run of one tab, one that Amazon signed out of on the way, or a group
// that may lack a charge raises nothing, and an item closes then only for what the finance sheet says.

import { scrubBankIds } from "../../shared/bank-ids";
import { compareDates, formatDate } from "../../shared/dates";
import {
  AMAZON_PROPOSAL,
  type AmazonProposal,
  MAX_HOLDS_CHARS,
  type ProposedInvoice,
} from "../../shared/items/amazon-proposal";
import { bankLineSubjects } from "../../shared/items/bank-lines";
import { formatHolds } from "../../shared/items/holds";
import { bankLineKey, fingerprintOf, formatKey, type ItemKey, type RowSubject } from "../../shared/items/key";
import { type FoundItem, type ItemLine, newestByKey, stateOf, type StoredLine } from "../../shared/items/line";
import { planLines } from "../../shared/items/plan";
import type { ShowFormat } from "../../shared/no-row/rows";
import { formatDateIn, formatMoneyIn } from "../../shared/program-format";
import type { CellInfo } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import type { DocumentItems } from "./invoices/items";
import { itemName } from "./item-name";
import type { OrderDocument } from "./match";
import type { AmazonRun, LoadedDocument } from "./run";
import { type AmazonSheetRow, readAmazonRows } from "./sheet-rows";
import { MAX_INVOICES, MAX_OPTIONS, proposalParts, type SolvedGroup } from "./sum-proposals";

/** Amazon Invoices to Check, in the registry of kinds. */
const AMAZON_INVOICES = 8;

type Group = SolvedGroup<AmazonSheetRow, LoadedDocument>;
type Run = Pick<
  AmazonRun,
  "scope" | "fatal" | "sessionLapsed" | "filled" | "needsYou" | "proposedCombinations" | "notLoaded" | "notTold"
>;

/** An Amazon row of a month tab, and the bank line it is in a key; null when its date or amount can't be read. */
export interface AmazonLine {
  row: AmazonSheetRow;
  subject: RowSubject | null;
}

/** A month tab as a run read it. */
export interface AmazonTab {
  title: string;
  lines: AmazonLine[];
  /** The bank lines of other vendors. */
  others: RowSubject[];
}

export interface AmazonItemsInput {
  /**
   * What `runAmazonReceipts` said; null for a run without Amazon. A dry run's gives the plan a live run would, so its
   * caller stores nothing.
   */
  run: Run | null;
  /** Every month tab, from the cells the run read (`amazonTab`). A bank line that isn't in its tab here is gone. */
  tabs: readonly AmazonTab[];
  /** The Needs attention tab's lines. */
  stored: readonly ItemLine[];
  vendorName: string;
  formats: ShowFormat;
}

/** Why a group's charges get no item, in words for the run. */
export interface NotRaised {
  reason:
    | "none"
    | "too-many-options"
    | "too-many-invoices"
    | "too-large"
    | "below-zero"
    | "no-line"
    | "not-loaded"
    | "not-told";
  text: string;
}

export interface AmazonItemPlan {
  /**
   * In the order of the groups and their charges, to add at the tab's end. One can have the key of a line in `settle`,
   * whose place it takes. Close the lines first: a run stopped in between then raises the item again the next time,
   * where the other way round leaves two open lines of one item.
   */
  raise: FoundItem[];
  /** In the tab's order, each with How it closed. */
  settle: { line: StoredLine; how: string }[];
  notRaised: NotRaised[];
}

const HOW = {
  receipt: "The bank line has a receipt",
  changed: "The Amazon charges or invoices changed",
  gone: "The bank line is gone, or its date or amount changed",
  vendor: "The bank line has another vendor now",
} as const;

/** A month tab's Amazon rows, each with its bank line, and its other bank lines. */
export function amazonTab(
  title: string,
  cells: readonly (readonly CellInfo[])[],
  vendorName: string,
  money: Parameters<typeof bankLineSubjects>[2],
): AmazonTab {
  const subjects = new Map(bankLineSubjects(title, cells, money).map((l) => [l.row - 1, l.subject]));
  const { rows, badAmounts } = readAmazonRows(title, cells, vendorName);
  const lines = [...rows, ...badAmounts]
    .sort((a, b) => a.rowIndex - b.rowIndex)
    .map((row) => ({ row, subject: subjects.get(row.rowIndex) ?? null }));
  for (const { rowIndex } of [...rows, ...badAmounts]) subjects.delete(rowIndex);
  return { title, lines, others: [...subjects.values()].filter((s) => s !== null) };
}

/**
 * The items a run raises and settles. An open item closes when its bank line has a receipt or is gone, or when its
 * charge has no such proposal any more. One whose proposal is another now under the same key is in both lists. An item
 * stays when the run didn't read its tab or couldn't tell. An item somebody dismissed, as Not Right does, isn't raised
 * again while its key is the same.
 */
export function planAmazonItems({ run, tabs, stored, vendorName, formats }: AmazonItemsInput): AmazonItemPlan {
  const plan: AmazonItemPlan = { raise: [], settle: [], notRaised: [] };
  // Without Amazon, or signed out before the first charge: nothing is known, so nothing changes.
  if (run === null || run.fatal !== null) return plan;

  const lines = tabs.flatMap((t) => t.lines);
  const byRow = new Map(lines.map((l) => [rowKey(l.row), l]));
  const lineOf = (row: AmazonSheetRow): AmazonLine | null => {
    const line = byRow.get(rowKey(row));
    return line && isSameLine(line.row, row) ? line : null;
  };
  const nameOf = (row: AmazonSheetRow): string =>
    [vendorName, formatDateIn(formats.dateFormat, row.date!), formatMoneyIn(formats.moneyFormat, row.amountCents)].join(
      ", ",
    );

  const seen = groupsSeen(run);
  const found: FoundItem[] = [];
  for (const { group, lacks } of seen.groups) {
    const open = group.charges.filter((c) => c.open && lineOf(c.row)?.row.hasReceipt !== true);
    if (open.length === 0) continue;
    const not = (reason: NotRaised["reason"], charges = open): void => {
      plan.notRaised.push({
        reason,
        text: whyNot(
          reason,
          charges.map((c) => nameOf(c.row)),
          group,
        ),
      });
    };
    if (lacks !== null || group.outcome.kind !== "proposal") {
      not(lacks ?? (group.outcome.kind as Exclude<Group["outcome"]["kind"], "proposal">));
      continue;
    }
    // The store takes no amount below zero, and an invoice like that isn't what the rule adds up.
    if (group.invoices.some((i) => i.totalCents !== null && i.totalCents < 0)) {
      not("below-zero");
      continue;
    }
    const holds = proposalOf(group, (row) => lineOf(row)?.subject ?? null);
    if (holds === null) {
      not("too-large");
      continue;
    }
    const unnamed: Group["charges"] = [];
    for (const charge of open) {
      const subject = lineOf(charge.row)?.subject ?? null;
      if (subject === null) unnamed.push(charge);
      else {
        const listed = seen.invoices.get(rowKey(charge.row));
        // The run names them for every charge it proposes for. Without them the key would be another, for good.
        if (listed === undefined) throw new Error("The run named no invoices for a charge it has a proposal for");
        const fingerprint = chargeFingerprint(charge, listed);
        found.push(itemOf({ kind: AMAZON_INVOICES, subject, fingerprint }, nameOf(charge.row), holds));
      }
    }
    if (unnamed.length > 0) not("no-line", unnamed);
  }

  const bySubject = new Map(lines.flatMap((l) => (l.subject === null ? [] : [[bankLineKey(l.subject), l] as const])));
  const others = new Set(tabs.flatMap((t) => t.others.map(bankLineKey)));
  // As a key has a tab's title.
  const read = new Set(tabs.map((t) => scrubBankIds(t.title)));
  const filled = new Map(run.filled.map((f) => [rowKey(f.row), f.row]));
  /** How an item that the run doesn't propose is over; null while it isn't, or the run can't tell. */
  const over = ({ subject }: ItemKey): string | null => {
    if (subject.type !== "row") return null;
    const row = bySubject.get(bankLineKey(subject))?.row;
    if (row === undefined) {
      if (!read.has(scrubBankIds(subject.tab))) return null;
      return others.has(bankLineKey(subject)) ? HOW.vendor : HOW.gone;
    }
    const isIn = (rows: ReadonlyMap<string, AmazonSheetRow>): boolean => {
      const its = rows.get(rowKey(row));
      return its !== undefined && isSameLine(its, row);
    };
    if (row.hasReceipt || isIn(filled)) return HOW.receipt;
    return isIn(seen.told) ? HOW.changed : null;
  };
  // An open line that says what is no longer so counts as closed, so its item is raised as any other is.
  const outdated = outdatedLines(stored, found);
  const lined = stored.map((l) => (l.known && outdated.has(l) ? { ...l, resolved: "now", dismissedBecause: "" } : l));
  const { add, close } = planLines(lined, AMAZON_INVOICES, { items: found, checked: (key) => over(key) !== null });
  plan.raise = add;
  plan.settle = [
    ...close.map((line) => ({ line, how: over(line.key)! })),
    ...[...outdated].map((line) => ({ line, how: HOW.changed })),
  ].sort((a, b) => a.line.row - b.line.row);
  return plan;
}

/**
 * The open lines of each item found whose newest line holds other charges, invoices or options than were found, or
 * can't be read. None of a key with a line that a later version wrote, as in `planLines`.
 */
function outdatedLines(stored: readonly ItemLine[], found: readonly FoundItem[]): Set<StoredLine> {
  const newest = newestByKey(stored);
  const open = stored.filter((l): l is StoredLine => l.known && stateOf(l) === "open");
  const later = new Set(open.filter((l) => l.holds.state === "later").map((l) => formatKey(l.key)));
  const changed = new Set(
    found.flatMap((item) => {
      const key = formatKey(item.key);
      const line = newest.get(key);
      if (line === undefined || stateOf(line) !== "open" || later.has(key)) return [];
      const holds = line.holds.state === "read" ? factsOf(line.holds.data as AmazonProposal) : null;
      return holds === factsOf(item.holds as AmazonProposal) ? [] : [key];
    }),
  );
  return new Set(open.filter((l) => changed.has(formatKey(l.key))));
}

/**
 * What a proposal says, as text to compare. Not the invoices' items: how they are read and shown can differ between two
 * versions, and two Macs that differ mustn't replace each other's items in turn.
 */
function factsOf({ charges, invoices, options }: AmazonProposal): string {
  return JSON.stringify([charges, invoices.map(({ id, orders, cents }) => [id, orders, cents]), options]);
}

interface GroupsSeen {
  /** Each group, and why it may lack a charge; null when the run saw it whole. */
  groups: { group: Group; lacks: "not-loaded" | "not-told" | null }[];
  /** The rows whose proposal the run worked out, or found to have none. */
  told: Map<string, AmazonSheetRow>;
  /** For each row whose invoices the run couldn't choose, every invoice its own orders list. */
  invoices: Map<string, readonly OrderDocument[]>;
}

function groupsSeen(run: Run): GroupsSeen {
  const seen: GroupsSeen = { groups: [], told: new Map(), invoices: new Map() };
  if (run.scope.tab !== null || run.scope.since !== null || run.sessionLapsed !== null) return seen;
  // A charge whose documents couldn't be loaded, or whose row can't be told, is in no group.
  const [notLoaded, notTold] = [new Set(run.notLoaded), new Set(run.notTold)];
  const lacksOf = (orderIds: readonly string[]) => {
    if (orderIds.some((id) => notLoaded.has(id))) return "not-loaded";
    return orderIds.some((id) => notTold.has(id)) ? "not-told" : null;
  };

  for (const n of run.needsYou) {
    if (n.kind === "ambiguous-invoice") seen.invoices.set(rowKey(n.row), n.candidates);
    // The run found this charge's documents, and unless a group below has it, none of them makes a proposal: they are
    // gone, on other charges, or one invoice that charges share and whose total can't be read.
    const orderIds =
      n.kind === "shared-total-unknown"
        ? [n.orderId]
        : n.kind === "ambiguous-invoice" || n.kind === "no-document"
          ? n.orderIds
          : null;
    if (orderIds !== null && lacksOf(orderIds) === null) seen.told.set(rowKey(n.row), n.row);
  }
  for (const group of run.proposedCombinations) {
    const lacks = lacksOf(group.orderIds);
    seen.groups.push({ group, lacks });
    // A charge's own orders can be whole while another of its group's isn't.
    for (const { row } of group.charges) {
      if (lacks === null) seen.told.set(rowKey(row), row);
      else seen.told.delete(rowKey(row));
    }
  }
  return seen;
}

/**
 * What an item is known by, beside its bank line: its own charge, and every invoice its own orders list, those the run
 * gave to other charges too. Nothing of any other row. A rejected proposal stays away by this, so how each part is
 * written never changes.
 */
function chargeFingerprint(charge: Group["charges"][number], listed: readonly OrderDocument[]): string {
  const { charges, invoices } = proposalParts({ charges: [charge], invoices: listed });
  return fingerprintOf([
    ...charges.map((c) => ["charge", c.date, c.amountCents, ...c.orderIds].join(" ")),
    // One listed under two of the orders is one invoice.
    ...new Set(invoices.map((i) => ["invoice", i.id, i.totalCents ?? "unreadable"].join(" "))),
  ]);
}

function itemOf(key: ItemKey & { subject: RowSubject }, name: string, holds: AmazonProposal): FoundItem {
  const month = parseMonthTab(key.subject.tab);
  return {
    key,
    month: month && { year: month.year, month: month.month },
    what: `${name}: invoices that add up to it`,
    where: scrubBankIds(key.subject.tab),
    waitFrom: null,
    holds,
  };
}

/**
 * The longest an item's name may be, tried in this order until the group fits in a cell. The last still gives the
 * Details note a run writes from whole names, which shows at most 40 characters of each.
 */
const NAME_LENGTHS = [Infinity, 200, 100, 60, 41];

/** What the group's items hold; null when it doesn't fit in a cell even without the invoices' items. */
function proposalOf(group: Group, subjectOf: (row: AmazonSheetRow) => RowSubject | null): AmazonProposal | null {
  if (group.outcome.kind !== "proposal") return null;
  const ids = [...new Set(group.invoices.map((i) => i.id))];
  const places = (documents: readonly LoadedDocument[]): number[] => documents.map((d) => ids.indexOf(d.id));
  const charges = group.charges.map(({ row, transaction }) => {
    const subject = subjectOf(row);
    return {
      date: formatDate(transaction.date),
      cents: Math.abs(transaction.amountCents),
      orders: [...new Set(transaction.orderIds)].sort(),
      line: subject && {
        tab: scrubBankIds(subject.tab),
        date: formatDate(subject.date),
        place: subject.place,
      },
    };
  });
  const options = group.outcome.options.map((option) => ({
    sets: option.charges.map((c) => places(c.invoices)),
    left: places(option.leftover),
  }));
  const withItems = (shown: (document: LoadedDocument) => ProposedInvoice["items"]): AmazonProposal => ({
    charges,
    invoices: ids.map((id) => {
      const copies = group.invoices.filter((i) => i.id === id);
      const { totalCents } = copies[0]!;
      return { id, orders: copies.map((i) => i.orderId), cents: totalCents, items: shown(copies[0]!) };
    }),
    options,
  });
  const fits = (holds: AmazonProposal): boolean => formatHolds(holds, AMAZON_PROPOSAL).length <= MAX_HOLDS_CHARS;

  for (const length of NAME_LENGTHS) {
    const holds = withItems((d) => itemsUpTo(d, length));
    if (fits(holds)) return holds;
  }
  const bare = withItems((d) => (itemsOf(d) ? "left out" : null));
  return fits(bare) ? bare : null;
}

/** The document's items; null when they can't be read, or hold a number the store doesn't take: below zero, or too long. */
function itemsOf({ items }: LoadedDocument): DocumentItems | null {
  if (!items) return null;
  const numbers = [items.discountCents, ...items.items.flatMap((i) => [i.quantity, i.grossCents])];
  return numbers.every((n) => Number.isSafeInteger(n) && n >= 0) ? items : null;
}

function itemsUpTo(document: LoadedDocument, nameLength: number): ProposedInvoice["items"] {
  const items = itemsOf(document);
  return (
    items && {
      lines: items.items.map((i) => ({
        name: itemName(i.name, nameLength),
        quantity: i.quantity,
        cents: i.grossCents,
      })),
      discount: items.discountCents,
    }
  );
}

function whyNot(reason: NotRaised["reason"], names: readonly string[], { outcome }: Group): string {
  const [it, its] = names.length === 1 ? ["it", "its"] : ["them", "their"];
  const invoices = outcome.kind === "too-many-invoices" ? outcome.invoices : 0;
  const why = {
    none: `no invoices add up to ${it} to the cent`,
    "too-many-options": `more than ${MAX_OPTIONS} sets of invoices add up to ${it}, so none is proposed`,
    "too-many-invoices": `${its} orders have ${invoices} invoices, more than the ${MAX_INVOICES} that are tried, so none is proposed`,
    "too-large": "the proposal is too long for the list",
    "below-zero": `an invoice of ${its} orders has a total below zero, so nothing is proposed`,
    "no-line":
      names.length === 1
        ? "its bank line can't be told in the finance sheet, so nothing is proposed"
        : "their bank lines can't be told in the finance sheet, so nothing is proposed",
    "not-loaded": `an order of a charge linked to ${it} couldn't be loaded, so this run worked out no proposal`,
    "not-told": `a bank line that may share ${its} orders fits more than one Amazon charge, so this run worked out no proposal`,
  }[reason];
  return `${names.join(" and ")}: ${why}`;
}

function rowKey(row: AmazonSheetRow): string {
  return `${row.rowIndex} ${row.tab}`;
}

/** Whether the row is still the one the run matched: someone can change the sheet while a run goes on. */
function isSameLine(a: AmazonSheetRow, b: AmazonSheetRow): boolean {
  return (
    a.date !== null &&
    b.date !== null &&
    compareDates(a.date, b.date) === 0 &&
    a.amountCents === b.amountCents &&
    a.orderId === b.orderId
  );
}
