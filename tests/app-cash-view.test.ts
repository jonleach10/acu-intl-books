// What a month's cash shows once it is open: each withdrawal with what used it, the payments with too little cash or no
// receipt, and the receipts that wait. Pure, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { CashPart, CashUse, CashWithdrawal, ItemCash } from "../src/app/api";
import { cashPartsView, withFolded } from "../src/app/web/cash-view";
import { openWords } from "../src/app/web/item-view";
import { receiptAskedFor } from "../src/app/web/pages";
import { cash, cashOf } from "./helpers/month-items";

const use = (vendor: string, used: string, over: Partial<CashUse> = {}): CashUse => ({
  ...{ is: "payment", vendor, date: "14.09.2026", used, partOf: null, noReceipt: false },
  ...over,
});
const withdrawal = (date: string, ...usedBy: CashUse[]): CashWithdrawal => ({
  ...{ vendor: "Example ATM", date, withdrawn: "€100.00", used: "€40.00", left: "€60.00", usedBy },
});
const part = (vendor: string, amount: string, open = amount): CashPart => ({
  ...{ tab: "Cash", vendor, date: "14.09.2026", amount, open },
});
const view = (parts: Partial<ItemCash>, receipts: { scan: string; what: string }[] = [], folded: number[] = []) =>
  cashPartsView({ parts: cashOf(parts), receipts }, folded);

describe("each withdrawal", () => {
  it("has what used it, the card fee and a payment's part named as what they are", () => {
    const fee = use("", "€5.00", { is: "fee" });
    const kiosk = use("Example Kiosk", "€12.90", { noReceipt: true });
    const cafe = use("", "€22.10", { partOf: "€31.00" });
    expect(view({ withdrawals: [withdrawal("08.09.2026", fee, kiosk, cafe)] }).withdrawals).toEqual([
      {
        ...{
          name: "Example ATM",
          date: "08.09.2026",
          withdrawn: "€100.00",
          used: "€40.00",
          left: "€60.00",
          open: true,
        },
        uses: [
          { name: "Card fee", date: "14.09.2026", used: "€5.00", notes: [] },
          { name: "Example Kiosk", date: "14.09.2026", used: "€12.90", notes: ["No receipt"] },
          { name: "No vendor", date: "14.09.2026", used: "€22.10", notes: ["Part of €31.00"] },
        ],
      },
    ]);
  });

  it("folds what used it at a click, and shows it at the next", () => {
    const withdrawals = [withdrawal("08.09.2026"), withdrawal("29.09.2026")];
    const open = (folded: number[]) => view({ withdrawals }, [], folded).withdrawals.map((w) => w.open);
    const once = withFolded([], 1);
    expect([open([]), open(once), open(withFolded(once, 1))]).toEqual([
      [true, true],
      [true, false],
      [true, true],
    ]);
  });

  it("is added up with the others, when there are others", () => {
    const together = { withdrawn: "€200.00", used: "€80.00", left: "€120.00" };
    const [one, two] = [withdrawal("08.09.2026"), withdrawal("29.09.2026")];
    expect(view({ withdrawals: [one, two], together }).together).toEqual(together);
    expect(view({ withdrawals: [one], together }).together).toBeNull();
  });
});

describe("the payments", () => {
  it("that no cash covers show what they lack, and of how much", () => {
    const short = [part("Example Market", "€20.00", "€12.30"), part("Example Kiosk", "€4.00")];
    expect(view({ short }).short).toEqual({
      heading: "Cash Payments Over the Cash Withdrawn, 2",
      lines: [
        { name: "Example Market", date: "14.09.2026", amount: "€12.30", notes: ["Part of €20.00"] },
        { name: "Example Kiosk", date: "14.09.2026", amount: "€4.00", notes: [] },
      ],
    });
  });

  it("say which Cash tab they are on while two years are open (#633)", () => {
    const old = { ...part("Example Kiosk", "€4.00"), tab: "Cash 2026" };
    expect(view({ short: [old], withoutReceipt: [old] })).toMatchObject({
      short: { lines: [{ notes: ["On Cash 2026"] }] },
      noReceipt: { lines: [{ notes: ["On Cash 2026"] }] },
    });
  });

  it("with no receipt say that only that is missing, unless cash is missing too", () => {
    const [kiosk, market] = [part("Example Kiosk", "€4.00"), part("Example Market", "€20.00")];
    expect(view({ withoutReceipt: [kiosk] }).noReceipt).toEqual({
      heading: "Cash Payments With No Receipt, 1",
      lines: [{ name: "Example Kiosk", date: "14.09.2026", amount: "€4.00", notes: [] }],
      note: "Its cash is counted as used. Only the receipt is missing.",
    });
    expect(view({ withoutReceipt: [kiosk, market] }).noReceipt?.note).toBe(
      "Their cash is counted as used. Only the receipts are missing.",
    );
    expect(view({ withoutReceipt: [kiosk], short: [kiosk] }).noReceipt?.note).toBeNull();
  });
});

describe("the receipts that wait", () => {
  it("each lead to their place on the Receipts screen", () => {
    const { waiting } = view({}, [{ scan: "scan 1&2", what: "Example Kiosk, 12.10.2026, €8.40" }]);
    expect(waiting).toMatchObject({
      heading: "Cash Receipts Still Waiting, 1",
      receipts: [{ what: "Example Kiosk, 12.10.2026, €8.40", address: "/receipts?receipt=scan%201%262" }],
      note: expect.stringContaining("uses the oldest cash first"),
    });
    expect(receiptAskedFor(waiting!.receipts[0]!.address.slice("/receipts".length))).toBe("scan 1&2");
  });

  it("have no place when there are none, and nor has anything else", () => {
    const nothing = { withdrawals: [], together: null, short: null, noReceipt: null, waiting: null };
    expect(view({})).toEqual(nothing);
    expect(receiptAskedFor("")).toBeNull();
  });
});

it("a month's cash drawn by itself, after a click, still names its lines", () => {
  const parts = {
    left: [part("Example ATM", "€80.00", "€37.60")],
    short: [part("Example Market", "€20.00", "€12.00")],
    withoutReceipt: [part("Example Kiosk", "€4.00")],
  };
  expect(openWords(cash({ cash: cashOf(parts), where: "" })).facts).toEqual([
    { term: "Cash Withdrawn", texts: ["Example ATM, 14.09.2026, €80.00: €37.60 unaccounted"] },
    { term: "Cash Payments", texts: ["Example Market, 14.09.2026, €20.00: €12.00 more than was withdrawn"] },
    { term: "Cash Payments With No Receipt", texts: ["Example Kiosk, 14.09.2026, €4.00"] },
    { term: "Label", texts: ["None"] },
  ]);
  const old = cashOf({ withoutReceipt: [{ ...part("Example Kiosk", "€4.00"), tab: "Cash 2026" }] });
  expect(openWords(cash({ cash: old, where: "" })).facts[0]!.texts).toEqual([
    "Example Kiosk, 14.09.2026, €4.00, on Cash 2026",
  ]);
});
