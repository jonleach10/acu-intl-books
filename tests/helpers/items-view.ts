// An empty needs-attention list, and no cash, for a made-up GET /api/months.

import type { CashView, ItemsView } from "../../src/app/api";

export const NO_ITEMS: ItemsView = {
  open: [],
  needsYou: 0,
  waiting: 0,
  months: [],
  noMonth: null,
  missing: null,
  unread: false,
};

export const NO_CASH: CashView = { months: [], receipts: [] };
