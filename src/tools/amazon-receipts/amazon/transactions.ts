// Parses the amazon.de Your Wallet > Transactions list. The page loads it 20 rows at a time from
// POST /payments-portal/data/iris/live/v1/data/manage/get-transactions, and each response carries
// `displayResponse.lastEvaluatedKey` for the next page (left out on the last one).
//
// Rows have no ID of their own, and identical rows aren't copies: one order can show several separate
// refunds of one amount on the same day. Never collapse rows that look alike.

import { type CalendarDate, isValidDate } from "../../../shared/dates";
import { parseMoney } from "../../../shared/money";

export const TRANSACTIONS_PATH = "/payments-portal/data/iris/live/v1/data/manage/get-transactions";

export interface AmazonTransaction {
  date: CalendarDate;
  /** Signed cents as the bank sees them: charges negative, refunds positive. */
  amountCents: number;
  kind: "charge" | "refund";
  /** Usually one. A single payment can cover several orders. Prime and digital orders start with D01. */
  orderIds: string[];
  /** What the bank statement shows: "AMZN Mktp DE", "Amazon.de", "AMZNPrime DE". */
  descriptor: string;
  /** "COMMERZBANK AG •••000" */
  paymentMethod: string;
}

export interface TransactionsPage {
  transactions: AmazonTransaction[];
  /** Pass it back to load the next page; null on the last page, where Amazon leaves the key out. */
  nextKey: string | null;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const DISPLAY_DATE = /^(\d{1,2}) ([A-Za-z]{3,4}) (\d{4})$/;
const ORDER_DISPLAY = /^Order #([0-9A-Z]{3}-\d{7}-\d{7})$/;
const AMOUNT = /^([-+])(€[\d,]+\.\d{2})$/;

/** Parses the body of one get-transactions response. Throws on anything it does not recognise. */
export function parseTransactionsResponse(body: string): TransactionsPage {
  const json: unknown = JSON.parse(body);
  const response = asRecord(json, "response");
  if (response.responseCode !== "success") {
    throw new Error(`Transactions response was not a success: ${JSON.stringify(response.responseCode)}`);
  }
  const display = asRecord(response.displayResponse, "displayResponse");
  const list = display.transactionsList;
  if (!Array.isArray(list)) throw new Error("Transactions response has no transactionsList");

  // The last page leaves the key out; it is not null there.
  const key = display.lastEvaluatedKey ?? null;
  if (key !== null && typeof key !== "string") throw new Error("Transactions response has an unreadable lastEvaluatedKey");

  return { transactions: list.map((row, i) => parseRow(row, i)), nextKey: key };
}

/**
 * Parses the first page, which the transactions page embeds in `<script id="__NEXT_DATA__">` rather
 * than fetching. Same rows as the API; its paging fields are `hasMore` and `lastEvaluatedPageKey`.
 */
export function parseEmbeddedTransactions(nextDataJson: string): TransactionsPage {
  const json: unknown = JSON.parse(nextDataJson);
  const pageProps = asRecord(asRecord(json, "page data").props, "page data props").pageProps;
  const state = asRecord(asRecord(pageProps, "page props").state, "page state");
  const response = asRecord(state.transactionResponseState, "transactionResponseState");
  const list = asRecord(response.visibleTransactionResponse, "visibleTransactionResponse").transactionList;
  if (!Array.isArray(list)) throw new Error("Embedded transactions have no transactionList");

  const key = response.lastEvaluatedPageKey ?? null;
  if (key !== null && typeof key !== "string") throw new Error("Embedded transactions have an unreadable lastEvaluatedPageKey");

  return { transactions: list.map((row, i) => parseRow(row, i)), nextKey: response.hasMore === true ? key : null };
}

/** The date text Amazon shows, "19 Apr 2026" or "17 Sept 2026". */
export function parseDisplayDate(text: string): CalendarDate {
  const m = DISPLAY_DATE.exec(text.trim());
  const month = m ? MONTHS[m[2]!.slice(0, 3).toLowerCase()] : undefined;
  if (!m || month === undefined) throw new Error(`Not an Amazon transaction date: ${JSON.stringify(text)}`);
  const date = { year: Number(m[3]), month, day: Number(m[1]) };
  if (!isValidDate(date)) throw new Error(`Not an Amazon transaction date: ${JSON.stringify(text)}`);
  return date;
}

function parseRow(row: unknown, index: number): AmazonTransaction {
  const at = `transaction ${index + 1}`;
  const r = asRecord(row, at);
  const status = asRecord(r.statusInfo, `${at} statusInfo`);

  const kind = KINDS[`${String(status.status)}/${String(status.amountDetailsStatusType)}`];
  if (!kind) {
    throw new Error(`${at}: unknown status ${JSON.stringify(status.status)} / ${JSON.stringify(status.amountDetailsStatusType)}`);
  }

  const amount = AMOUNT.exec(asString(r.formattedAmount, `${at} amount`));
  if (!amount) throw new Error(`${at}: not an amount: ${JSON.stringify(r.formattedAmount)}`);
  const amountCents = (amount[1] === "-" ? -1 : 1) * parseMoney(amount[2]!);
  if ((kind === "charge") !== amountCents < 0) {
    throw new Error(`${at}: a ${kind} cannot be ${JSON.stringify(r.formattedAmount)}`);
  }

  const orders = r.orderData;
  if (!Array.isArray(orders) || orders.length === 0) throw new Error(`${at}: no order`);
  const orderIds = orders.map((o) => {
    const display = asString(asRecord(o, `${at} order`).orderDisplayString, `${at} order`);
    const id = ORDER_DISPLAY.exec(display)?.[1];
    if (!id) throw new Error(`${at}: not an order: ${JSON.stringify(display)}`);
    return id;
  });

  const method = asRecord(r.paymentMethodDisplayStringData, `${at} payment method`);
  const number = asRecord(method.paymentMethodNumber, `${at} payment method number`);
  const paymentMethod = `${asString(method.paymentMethodName, `${at} payment method`)} ${asString(number.prefix, at)}${asString(number.lastDigits, at)}`;

  return {
    date: parseDisplayDate(asString(r.formattedDate, `${at} date`)),
    amountCents,
    kind,
    orderIds,
    descriptor: asString(r.statementDescriptor, `${at} descriptor`),
    paymentMethod,
  };
}

const KINDS: Record<string, AmazonTransaction["kind"] | undefined> = {
  "Approved/Charge": "charge",
  "Approved/Refund": "refund",
};

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Expected ${what} to be an object`);
  return value as Record<string, unknown>;
}

function asString(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Error(`Expected ${what} to be text`);
  return value;
}
