// The place of the Cash page's card for cash withdrawals that aren't on the Cash tab (cash-waiting.ts). It is a one-way door,
// open to the admin's click alone: a test names what may reach the card.

import type { CashAdded, CashNotAdded, CashWaiting } from "../api";
import { cashCard } from "./cash-waiting";
import type { ActionApp } from "./single-action";
import type { ReadWork } from "./work-ports";

export interface CashCard {
  /** What waits. It only reads. */
  read(work: Pick<ReadWork, "ports" | "program" | "targets">): Promise<CashWaiting>;
  /** The admin's click, a single action. It never throws. */
  add(app: ActionApp, body: unknown): Promise<CashAddAnswer>;
}

export type CashAddAnswer =
  { status: 200; body: CashAdded } | { status: 400 | 404 | 409 | 410 | 422 | 502; body: CashNotAdded };

/** Makes one for an app, which keeps the bank exports it has read. */
export const CASH_CARD: () => CashCard = cashCard;
