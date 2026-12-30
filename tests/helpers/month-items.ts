// A made-up month and its open items, as GET /api/months gives them, for the tests of a month's page. The counts are
// worked out from the items here, as the server does.

import type {
  CashView,
  ClosedItemView,
  ItemCash,
  ItemDetail,
  ItemView,
  LineDetail,
  MonthBankLine,
  MonthLine,
  MonthsView,
} from "../../src/app/api";
import { NO_CASH } from "./items-view";

export const OCTOBER = { year: 2026, month: 10, key: "2026-10", name: "October 2026" };
const TAB = "(10) October 2026";

export const item = (over: Partial<ItemView>): ItemView => ({
  id: "an-item",
  kind: 3,
  kindName: "Unsure Match",
  about: "file",
  state: "needs-you",
  month: OCTOBER,
  what: "A receipt",
  where: "",
  line: null,
  cash: null,
  says: [],
  needsYouOn: null,
  waits: null,
  label: "",
  also: [],
  names: null,
  holds: null,
  ...over,
});

/** An item the admin dismissed. */
export const closedItem = (over: Partial<ClosedItemView>): ClosedItemView => ({
  id: "a-closed-item",
  kind: 9,
  kindName: "Recheck Proposal",
  state: "dismissed",
  month: OCTOBER,
  what: "A closed item",
  where: "",
  closedAt: "15.11.2026 at 08:40",
  closedBy: "The admin",
  how: "",
  because: "The vendor is right",
  label: "",
  ...over,
});

/** The server's answer about an item: a label for an open one, and Reopen for one that is over. */
export function detailOf(item: ItemView | ClosedItemView, offers: Partial<ItemDetail["offers"]> = {}): ItemDetail {
  const open = item.state === "waiting" || item.state === "needs-you";
  return {
    item,
    labels: ["Ask Someone", "Waiting for the Vendor"],
    offers: { label: open, dismiss: false, reopen: !open, ...offers },
    missing: null,
    seen: "seen-1",
  };
}

type Line = Partial<MonthBankLine> & { vendor: string };
export const bankLine = (over: Line): MonthBankLine => ({
  tab: TAB,
  date: "03.10.2026",
  amount: "€24.90",
  key: `row:${over.vendor}`,
  category: "Books",
  state: "done",
  receipt: { kind: "file", fileId: "demo-file" },
  ...over,
});

/** The server's answer about a bank line: four Categories, two tags, and rules that give it nothing. */
export function lineDetail(line: MonthBankLine, over: Partial<LineDetail> & { tags?: string[] } = {}): LineDetail {
  const { tags = [], ...rest } = over;
  const { tab, date, vendor, amount, key, category } = line;
  return {
    line: { tab, date, vendor, amount, key, category },
    month: OCTOBER.name,
    choices: {
      category: { holds: category, choices: ["Books", "Meals", "Travel", "Transport"], says: null },
      tag: { holds: tags, choices: ["Events", "Term 1"], says: null },
    },
    rules: { category: "", tags: [], says: "Matched by the Vendor column" },
    missing: [],
    seen: `seen-${category}-${tags.join("-")}`,
    ...rest,
  };
}

type OnLine = Partial<NonNullable<ItemView["line"]>>;
/** The item on the bank line in this place, with no receipt unless it says otherwise. */
export const onLine = (position: number, line: MonthBankLine, over: Partial<ItemView> = {}, on: OnLine = {}) => {
  const { tab, date, vendor, amount, key, category } = line;
  return item({
    id: `item-${vendor}`,
    kind: 1,
    kindName: "Missing Receipt",
    about: "row",
    what: `${vendor}, ${date}, ${amount}, October 2026`,
    where: tab,
    says: ["It has no receipt yet."],
    ...over,
    line: {
      ...{ tab, date, vendor, amount, key, category, position },
      missingReceipt: true,
      receiptWaits: null,
      noCategory: false,
      ...on,
    },
  });
};

export const cash = (over: Partial<ItemView> = {}): ItemView =>
  item({
    id: "october-cash",
    kind: 10,
    kindName: "Cash Unaccounted",
    about: "month",
    what: "Cash, October 2026",
    where: "Cash",
    says: ["Cash unaccounted: €37.60."],
    cash: cashOf({ amount: "€37.60" }),
    ...over,
  });

/** A month's cash with nothing behind it but what is given. */
export const cashOf = (over: Partial<ItemCash> = {}): ItemCash => ({
  amount: "",
  of: "2026-10",
  withdrawals: [],
  together: { withdrawn: "€0.00", used: "€0.00", left: "€0.00" },
  left: [],
  short: [],
  withoutReceipt: [],
  ...over,
});

const countsOf = (items: readonly { state: string }[]) => ({
  needsYou: items.filter((i) => i.state === "needs-you").length,
  waiting: items.filter((i) => i.state === "waiting").length,
});

interface Read {
  lines?: MonthBankLine[];
  open?: ItemView[];
  month?: Partial<MonthLine>;
  items?: Partial<MonthsView["items"]>;
  cash?: Partial<CashView>;
}

/** A read with October alone. */
export function octoberView({ lines = [], open = [], month, items, cash }: Read = {}): MonthsView {
  const done = lines.filter((l) => l.state === "done").length;
  const own = open.filter((i) => i.month !== null);
  const october: MonthLine = {
    tab: TAB,
    name: OCTOBER.name,
    key: OCTOBER.key,
    state: "needs-you",
    stateLabel: "Needs You",
    bankLines: lines.length,
    done,
    ...countsOf(lines),
    missingAmount: "€0.00",
    notes: [],
    lines,
    firstWait: null,
    ...month,
  };
  return {
    sheet: "test copy",
    readOn: "10.11.2026",
    year: null,
    months: [october],
    items: {
      open,
      ...countsOf(open),
      months: [{ month: OCTOBER.key, ...countsOf(own), apart: [] }],
      noMonth: null,
      missing: null,
      unread: false,
      ...items,
    },
    finishedYears: [],
    cash: { ...NO_CASH, ...cash },
  };
}
