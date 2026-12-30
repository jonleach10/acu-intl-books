// The receipt for a Prime fee. Each monthly charge carries its own D01- order in Transactions
// ("AMZNPrime DE", Order #D01-…), and that order's invoice list offers only the "Printable Order
// Summary": Order No., the charge date, net, MwSt and total, sold by Amazon EU S.à r.l. It is
// downloaded like any order summary (orders.ts downloadDocument).

import type { DocumentLink } from "./orders";
import { D01_ORDER_ID, orderSummaryUrl } from "./pages";

export function primeReceiptLink(orderId: string): DocumentLink {
  if (!D01_ORDER_ID.test(orderId)) throw new Error(`Not a Prime or digital (D01-) order: "${orderId}"`);
  return { orderId, kind: "order-summary", url: orderSummaryUrl(orderId) };
}
