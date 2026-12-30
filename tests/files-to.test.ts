import { describe, expect, it } from "vitest";
import { type CalendarDate, parseDate } from "../src/shared/dates";
import { filesTo } from "../src/shared/files-to";
import type { ShowFormat } from "../src/shared/no-row/rows";
import { parseMoneyFormat } from "../src/shared/program-format";
import type { InboxSheetRow } from "../src/tools/receipts-inbox/rows";

// Synthetic data only: made-up vendors, amounts and dates.
const OCTOBER = "(10) October 2026";
const NOVEMBER = "(11) November 2026";
const date = (text: string): CalendarDate => parseDate(text);

const DEFAULT: ShowFormat = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" };
const GERMAN_ISO: ShowFormat = { moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "YYYY-MM-DD" };
const US: ShowFormat = { moneyFormat: parseMoneyFormat("$1,234.56")!, dateFormat: "MM/DD/YYYY" };

function row(o: Partial<InboxSheetRow> = {}): InboxSheetRow {
  return {
    tab: OCTOBER,
    rowIndex: 776,
    date: date("01.10.2026"),
    dateText: "01.10.2026",
    amountCents: 1234,
    amountText: "-€12.34",
    vendor: "Example Vendor",
    category: "",
    hasReceipt: false,
    receiptFileId: null,
    receiptCol: 6,
    ...o,
  };
}

describe("filesTo", () => {
  it("names the row by vendor, date, amount and month, in the default format", () => {
    expect(filesTo(row(), DEFAULT)).toBe("Files to: Example Vendor, 01.10.2026, €12.34, October");
  });

  it("writes the date and amount in the program's own formats", () => {
    const big = row({ amountCents: 123456 });
    expect(filesTo(big, GERMAN_ISO)).toBe("Files to: Example Vendor, 2026-10-01, 1.234,56 €, October");
    expect(filesTo(big, US)).toBe("Files to: Example Vendor, 10/01/2026, $1,234.56, October");
  });

  it("takes the month from the row's tab, by name", () => {
    const lateBooking = row({ tab: NOVEMBER, date: date("30.10.2026"), dateText: "30.10.2026" });
    expect(filesTo(lateBooking, DEFAULT)).toBe("Files to: Example Vendor, 30.10.2026, €12.34, November");
  });

  it("shows money in with a leading +, as the sheet does, so a refund and its charge read differently", () => {
    const charge = row({ vendor: "Example Hostel", amountCents: 2000, amountText: "€20.00" });
    const refund = row({ vendor: "Example Hostel", amountCents: 2000, amountText: "+€20.00", targetOnly: "money-in" });
    expect(filesTo(charge, DEFAULT)).toBe("Files to: Example Hostel, 01.10.2026, €20.00, October");
    expect(filesTo(refund, DEFAULT)).toBe("Files to: Example Hostel, 01.10.2026, +€20.00, October");
    expect(filesTo(refund, GERMAN_ISO)).toBe("Files to: Example Hostel, 2026-10-01, +20,00 €, October");
    expect(filesTo(refund, US)).toBe("Files to: Example Hostel, 10/01/2026, +$20.00, October");
  });

  it("shows an amount it can't read as the cell has it, never as a zero amount", () => {
    const typed = row({ vendor: "Muster Market", amountCents: 0, amountText: " 12,34 € " });
    const moneyInUnread = row({ vendor: "Example Refund", amountCents: 0, amountText: "+€30.00" });
    expect(filesTo(typed, DEFAULT)).toBe("Files to: Muster Market, 01.10.2026, 12,34 €, October");
    expect(filesTo(moneyInUnread, US)).toBe("Files to: Example Refund, 10/01/2026, +€30.00, October");
  });

  it("never names a row number", () => {
    const rows = [
      row(),
      row({ rowIndex: 3, vendor: "Muster Market", amountCents: 990 }),
      row({ rowIndex: 0 }),
      row({ rowIndex: 5, targetOnly: "money-in", amountText: "+€12.34" }),
      row({ rowIndex: 9, amountCents: 0, amountText: "12,34 €" }),
    ];
    for (const f of [DEFAULT, GERMAN_ISO, US]) {
      for (const r of rows) {
        const text = filesTo(r, f);
        expect(text).not.toMatch(/\brow \d/i);
        expect(text).not.toMatch(/\brow\b/i);
      }
    }
    expect(filesTo(row(), DEFAULT)).not.toContain("777");
  });

  it("is pure: the same row and program give the same words, and the row is left as it was", () => {
    const r = row();
    const before = structuredClone(r);
    expect(filesTo(r, US)).toBe(filesTo(r, US));
    expect(r).toEqual(before);
  });
});
