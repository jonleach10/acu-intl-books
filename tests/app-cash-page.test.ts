// What the Cash page decides: every month with cash, newest first, with its state in words, what a month shows once it is
// open, and the count in the menu. Pure, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { CashMonth, CashWithdrawal, ItemView, MonthsView } from "../src/app/api";
import { cashCount, cashItems, cashPage, openedItem } from "../src/app/web/cash-page";
import { monthPage, pageAtFirst } from "../src/app/web/month-view";
import type { MonthsRead } from "../src/app/web/months-view";
import { cash, cashOf, item, octoberView } from "./helpers/month-items";

const WITHDRAWN: CashWithdrawal = {
  ...{ vendor: "Example ATM", date: "08.09.2026", withdrawn: "€100.00", used: "€100.00", left: "€0.00", usedBy: [] },
};
const month = (key: string, name: string, balanced: CashMonth["balanced"] = null): CashMonth => ({
  ...{ key, name, balanced },
});
const RECEIPTS = [{ scan: "scan-kiosk", what: "Example Kiosk, 12.11.2026, €8.40" }];
const october = cash({ label: "Ask Someone", cash: cashOf({ amount: "€37.60" }) });
/** A month with no tab of its own: its item is on October's page. */
const november = cash({
  ...{ id: "november-cash", what: "Cash, November 2026", state: "waiting", waits: "Needs you from 07.12.2026" },
  ...{ says: ["November 2026: Cash unaccounted: €12.00."], cash: cashOf({ amount: "€12.00", of: "2026-11" }) },
});
const MONTHS = [
  month("2026-11", "November 2026"),
  month("2026-10", "October 2026"),
  month("2026-09", "September 2026", cashOf({ withdrawals: [WITHDRAWN] })),
  month("2026-08", "August 2026", cashOf()),
];
const view = (open: ItemView[] = [october, november], over: Partial<MonthsView> = {}): MonthsView => ({
  ...octoberView({ open, cash: { months: MONTHS, receipts: RECEIPTS } }),
  ...over,
});
const rows = (open: string | null = null) => cashPage(view(), open).rows;

describe("the Cash page", () => {
  it("lists every month with cash in the server's order, each with its state in words and what is wrong", () => {
    expect(rows().map((r) => [r.name, r.state, r.says])).toEqual([
      [
        "November 2026",
        { label: "Waiting", tint: "waiting" },
        "November 2026: Cash unaccounted: €12.00. Needs you from 07.12.2026.",
      ],
      ["October 2026", { label: "Needs You", tint: "needs-you" }, "Cash unaccounted: €37.60."],
      ["September 2026", { label: "Balanced", tint: null }, null],
      ["August 2026", { label: "Balanced", tint: null }, null],
    ]);
  });

  it("opens a month on the same parts as the month's own cash row, with its item", () => {
    const row = rows("2026-10")[1]!;
    const onMonth = monthPage(view(), "2026-10", { ...pageAtFirst, line: "october-cash" });
    if ("noTab" in onMonth) throw new Error(onMonth.noTab);
    const own = onMonth.gaps.find((r) => r.id === "october-cash")!;
    expect([row.cash, row.item!.words]).toEqual([own.cash, own.opened]);
    expect(row).toMatchObject({ open: true, says: null, tag: null, item: { id: "october-cash" }, page: "2026-10" });
    expect(row.cash.receipts).toEqual(RECEIPTS);
  });

  it("shows the label the admin gave a month, and keeps from when one needs the admin once it is open", () => {
    expect(rows().map((r) => r.tag)).toEqual([null, "Ask Someone", null, null]);
    expect(rows("2026-11")[0]!.says).toBe("Needs you from 07.12.2026.");
  });

  it("knows an item it had when a month was opened, also once that month is balanced", () => {
    const both = [
      { id: "november-cash", page: "2026-10" },
      { id: "october-cash", page: "2026-10" },
    ];
    expect(cashItems(cashPage(view(), null), [])).toEqual(both);
    expect(cashItems(cashPage(view([november]), null), both)).toEqual(both);
  });

  it("opens a balanced month on its withdrawals, with nothing to do, and says so where there was none", () => {
    expect(rows("2026-09")[2]).toMatchObject({
      ...{ open: true, item: null, page: null, note: null },
      cash: { parts: { withdrawals: [WITHDRAWN] }, receipts: [] },
    });
    expect(rows("2026-08")[3]!.note).toMatch(/^No cash was withdrawn in this month\./);
  });

  it("names the item whose result goes when its month is closed", () => {
    const opened = [null, "2026-11", "2026-09"].map((key) => openedItem(cashPage(view(), key)));
    expect(opened).toEqual([null, { id: "november-cash", page: "2026-10" }, null]);
  });

  it("says which sheet it is from, and why labels may be missing", () => {
    const page = cashPage(view(), null);
    expect(page.lede).toContain("on the test copy, read on 10.11.2026.");
    const missing = "The Needs attention tab can't be read, so only what the finance sheet shows is here.";
    const without = view();
    expect(cashPage({ ...without, items: { ...without.items, missing } }, null).missing).toEqual([missing]);
    expect(page.missing).toEqual([]);
  });

  it("says which open year has no Cash tab", () => {
    const noTab = ["The finance sheet for 2025 has no Cash tab, so its cash isn't here."];
    const { cash } = view();
    expect(cashPage(view([october], { cash: { ...cash, noTab } }), null).missing).toEqual(noTab);
  });
});

describe("the count beside Cash", () => {
  const read = (open: ItemView[]): MonthsRead => ({ state: "shown", view: view(open), failure: null });
  it("is the months whose cash needs the admin, and none when there are none", () => {
    const september = cash({ id: "september-cash", cash: cashOf({ of: "2026-09" }) });
    expect(cashCount(read([october, november, item({})]))).toEqual({ shown: "1", said: "1 month's cash needs you" });
    expect(cashCount(read([october, september]))).toEqual({ shown: "2", said: "2 months' cash needs you" });
    expect([cashCount(read([november, item({})])), cashCount({ state: "loading" })]).toEqual([null, null]);
  });
});
