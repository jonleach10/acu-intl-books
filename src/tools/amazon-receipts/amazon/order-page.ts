// Reads the refund off an amazon.de order details page (gp/css/summary/edit.html).
//
// The order summary is a list of `.od-line-item-row`s, each a label cell and a value cell. A
// refunded order adds a "Refund Total" row; clicking it opens a popover of the same rows:
// "Item(s) refund", "Tax refund" and "Refund Total". The labels are English: the page is read
// with the account in English.

import type { Page } from "playwright";
import { tryParseMoney } from "../../../shared/money";

export const ORDER_PAGE_SELECTORS = {
  /** The link that opens the refund breakdown. */
  refundTrigger: '[data-action="a-popover"]',
  refundTriggerText: "Refund Total",
  popoverRows: ".a-popover-content .od-line-item-row",
  label: ".od-line-item-row-label",
  value: ".od-line-item-row-content",
} as const;

export interface LineItemText {
  label: string;
  value: string;
}

export interface OrderRefund {
  itemsCents: number;
  taxCents: number;
  totalCents: number;
}

/** Turns the popover's rows into a refund. Throws when a row is unknown or the amounts do not add up. */
export function parseRefundRows(rows: readonly LineItemText[]): OrderRefund {
  const found: Partial<OrderRefund> = {};
  for (const { label, value } of rows) {
    const key = refundField(label);
    if (!key) throw new Error(`Unknown refund row: ${JSON.stringify(label)}`);
    const cents = tryParseMoney(value.replace(/\s+/g, ""));
    if (cents === null) throw new Error(`Refund row ${JSON.stringify(label)} has no amount: ${JSON.stringify(value)}`);
    if (found[key] !== undefined) throw new Error(`Refund row ${JSON.stringify(label)} appears twice`);
    found[key] = cents;
  }

  const { itemsCents, taxCents, totalCents } = found;
  if (itemsCents === undefined || taxCents === undefined || totalCents === undefined) {
    throw new Error(`Refund breakdown is incomplete: ${rows.map((r) => r.label).join(", ") || "no rows"}`);
  }
  if (itemsCents + taxCents !== totalCents) {
    throw new Error(`Refund items ${itemsCents} + tax ${taxCents} is not the total ${totalCents} (cents)`);
  }
  return { itemsCents, taxCents, totalCents };
}

function refundField(label: string): keyof OrderRefund | null {
  switch (label.replace(/\s+/g, " ").trim().toLowerCase()) {
    case "item(s) refund":
      return "itemsCents";
    case "tax refund":
      return "taxCents";
    case "refund total":
      return "totalCents";
    default:
      return null;
  }
}

/** The refund on the order page the browser is on, or null when the order has none. */
export async function readOrderRefund(page: Page): Promise<OrderRefund | null> {
  const trigger = page
    .locator(ORDER_PAGE_SELECTORS.refundTrigger)
    .filter({ hasText: ORDER_PAGE_SELECTORS.refundTriggerText })
    .first();
  if ((await trigger.count()) === 0) return null;

  await trigger.click();
  const rows = page.locator(ORDER_PAGE_SELECTORS.popoverRows);
  await rows.first().waitFor({ state: "visible" });

  const texts: LineItemText[] = [];
  for (const row of await rows.all()) {
    texts.push({
      label: await row.locator(ORDER_PAGE_SELECTORS.label).innerText(),
      value: await row.locator(ORDER_PAGE_SELECTORS.value).innerText(),
    });
  }
  await page.keyboard.press("Escape");
  return parseRefundRows(texts);
}
