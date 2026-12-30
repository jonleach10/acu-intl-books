// The Commerzbank CSV export: UTF-8 with a BOM, CRLF, ";" separated, no quoting. The booking text can
// contain ";" (the currency-exchange rows), so the fixed columns are found from the IBAN and the
// currency rather than from the left. Pure: no file access.

import { isIban } from "../../../shared/bank-ids";
import { isValidDate, tryParseDate } from "../../../shared/dates";
import { stripBom } from "../text";
import type { BankFormat, BankRow, ParsedStatement, PendingRow, PurchasedAt, RowKind } from "../bank-format";

export const COMMERZBANK_HEADER =
  "Booking date;Value date;Transaction type;Booking text;Amount;Currency;Account IBAN;Category;Sender;Recipient;Transfer purpose";

const CURRENCY = /^[A-Z]{3}$/;
const AMOUNT = /^-?(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/;
const AUTHORIZED_ON = /authorized on (\d{2}\.\d{2}\.\d{4})(?:,? (\d{2}:\d{2}))?/;
const PURCHASE = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/;
const ORDER_ID = /(?<![\w-])(?:\d{3}|D01)-\d{7}-\d{7}(?![\w-])/g;
const SEPA_REFERENCE = /End-To-End Reference:(.*?)(?= Mandate Reference:| Customer Reference:| ID Of Ordering Party:|$)/;
const NO_REFERENCE = /^(?:NOTPROVIDED|xxxx)$/i;
const CARD_REFUND_SENDER = "Commerzbank AG";

export const commerzbank: BankFormat = {
  id: "commerzbank",
  label: "Commerzbank CSV",
  detect: (firstLine) => firstLine.trim() === COMMERZBANK_HEADER,
  parse,
};

function parse(text: string): ParsedStatement {
  const statement: ParsedStatement = { account: "", booked: [], pending: [], errors: [] };
  const lines = stripBom(text).split(/\r?\n/);

  lines.forEach((raw, i) => {
    const line = i + 1;
    if (i === 0 || raw.trim() === "") return;
    const outcome = parseLine(raw, line, statement);
    if ("error" in outcome) statement.errors.push({ line, reason: outcome.error });
    else if ("pending" in outcome) statement.pending.push(outcome.pending);
    else statement.booked.push({ ...outcome.row, fileIndex: statement.booked.length });
  });
  return statement;
}

type LineOutcome = { error: string } | { pending: PendingRow } | { row: BankRow };

function parseLine(raw: string, line: number, statement: ParsedStatement): LineOutcome {
  const f = raw.split(";");
  if (f.some((field) => field.startsWith('"'))) return { error: "quoted fields are not supported" };

  // The IBAN follows the currency and is followed by category, sender, recipient and purpose.
  const anchors = f.flatMap((field, i) => (i >= 5 && f.length - i >= 5 && CURRENCY.test(f[i - 1]!) && isIban(field) ? [i] : []));
  if (anchors.length !== 1) {
    return { error: anchors.length === 0 ? "no IBAN and currency anchor found" : "more than one possible IBAN and currency anchor" };
  }
  const a = anchors[0]!;

  if (f[a - 1] !== "EUR") return { error: "currency is not EUR" };
  if (statement.account === "") statement.account = f[a]!;
  else if (f[a] !== statement.account) return { error: "row belongs to a different account than the first row" };

  const amountText = f[a - 2]!.trim();
  if (!AMOUNT.test(amountText)) return { error: "amount is not a valid number" };
  const amountCents = toCents(amountText);

  const bookingText = f
    .slice(3, a - 2)
    .join(";")
    .replace(/[;\s]+$/, "");
  const collapsedText = collapse(bookingText);
  const sender = collapse(f[a + 2]!);
  const recipient = collapse(f[a + 3]!);
  const rawPurpose = collapse(f.slice(a + 4).join(";"));
  const cardRefund = sender === CARD_REFUND_SENDER && rawPurpose.startsWith("Karte Nr.");
  const purposeText = cardRefund ? withoutCardNumber(rawPurpose) : rawPurpose;
  const counterparty =
    (cardRefund ? purposeText : "") ||
    (amountCents < 0 ? recipient || sender : sender || recipient) ||
    collapsedText.split(/, |\/| Karte Nr\./, 1)[0]!.slice(0, 40).trim();

  const bookingDateText = f[0]!.trim();
  if (bookingDateText === "") {
    const authorized = AUTHORIZED_ON.exec(collapsedText);
    if (!authorized) return { error: "booking date is blank and the row is not pending" };
    return {
      pending: {
        line,
        authorizedOn: authorized[1]!,
        counterparty,
        amountCents,
        purchasedAt: authorized[2] ? purchasedAt(authorized[1]!.split(".").reverse().join("-"), authorized[2]) : null,
      },
    };
  }
  const bookingDate = tryParseDate(bookingDateText);
  if (!bookingDate) return { error: "booking date is not a valid DD.MM.YYYY date" };

  const type = f[2]!.trim();
  const kind = kindOf(type, collapsedText);
  const foreign = kind === "card" ? readForeign(collapsedText, amountCents) : { foreign: null, notRead: false };
  return {
    row: {
      line,
      fileIndex: 0,
      bookingDate,
      amountCents,
      kind,
      counterparty,
      bankCategory: collapse(f[a + 1]!) || null,
      purpose: purposeText || null,
      sepaReference: sepaReference(collapsedText),
      amazonOrderIds: orderIds(purposeText, collapsedText),
      foreign: foreign.foreign,
      foreignNotRead: foreign.notRead,
      exchange: kind === "currency-exchange" ? readExchange(collapsedText) : null,
      cashFeeCents: kind === "cash" ? readCashFee(collapsedText) : null,
      ...(kind === "cash" && namesOtherCharge(collapsedText) ? { cashFeeNotRead: true } : {}),
      identityText: bookingText,
      purchasedAt: kind === "card" || kind === "cash" ? readPurchase(collapsedText) : null,
    } satisfies BankRow,
  };
}

function kindOf(type: string, text: string): RowKind {
  if (type === "Foreign currencies & precious metals" || /^(?:Ankauf|Verkauf) von Sorten/.test(text)) return "currency-exchange";
  if (type === "Interest/charges") return "fee";
  if (type === "Cash deposit/withdrawal") return "cash";
  if (type === "Transfer") return "transfer";
  if (type === "Debit" && text.includes("Kartenzahlung")) return "card";
  if (type === "Debit" && (text.includes("SEPA-CORE-DIRECT DEBIT") || text.includes("Mandate Reference:"))) return "direct-debit";
  return "other";
}

/** "2026-10-20 12:13:14" or "2026-09-17T19:05:46" in the booking text; null if absent or not a real time. */
function readPurchase(text: string): PurchasedAt | null {
  const m = PURCHASE.exec(text);
  return m ? purchasedAt(m[1]!, m[2]!) : null;
}

/** `isoDate` is YYYY-MM-DD, `time` HH:MM or HH:MM:SS. Never guesses: anything not real is null. */
function purchasedAt(isoDate: string, time: string): PurchasedAt | null {
  const [year = 0, month = 0, day = 0] = isoDate.split("-").map(Number);
  const [hours = 99, minutes = 99, seconds = 0] = time.split(":").map(Number);
  const date = { year, month, day };
  return isValidDate(date) && hours < 24 && minutes < 60 && seconds < 60 ? { date, time } : null;
}

function sepaReference(text: string): string | null {
  const ref = SEPA_REFERENCE.exec(text)?.[1]?.trim() ?? "";
  return ref === "" || NO_REFERENCE.test(ref) ? null : ref;
}

function orderIds(purpose: string, text: string): string[] {
  return [...new Set([...purpose.matchAll(ORDER_ID), ...text.matchAll(ORDER_ID)].map((m) => m[0]))];
}

/** "Karte Nr. 1234 56XX XXXX 0000 SHOP, CITY DE" → "SHOP, CITY DE". */
function withoutCardNumber(purpose: string): string {
  const tokens = purpose.replace(/^Karte Nr\.\s*/, "").split(" ");
  let skip = 0;
  while (skip < 4 && /^[0-9X]+$/.test(tokens[skip] ?? "")) skip++;
  return tokens.slice(skip).join(" ");
}

/** Reads Originalbetrag, Kurs and the foreign-use fee; accepted only if the arithmetic agrees with the amount. */
function readForeign(text: string, amountCents: number): { foreign: BankRow["foreign"]; notRead: boolean } {
  if (!text.includes("Originalbetrag")) return { foreign: null, notRead: false };
  const original = /Originalbetrag:\s*([\d.,]+)\s*([A-Z]{3})/.exec(text);
  const rate = /Kurs:\s*([\d.,]+)/.exec(text);
  const fee = /Entgelt Auslandseinsatz:\s*([\d.,]+)\s*EUR/.exec(text);
  const originalValue = original ? decimal(original[1]!) : null;
  const rateValue = rate ? decimal(rate[1]!) : null;
  const feeValue = fee ? decimal(fee[1]!) : null;
  if (!original || originalValue === null || rateValue === null || rateValue <= 0 || (fee && feeValue === null)) {
    return { foreign: null, notRead: true };
  }
  const feeCents = feeValue === null ? null : Math.round(feeValue * 100);
  const expected = Math.round((originalValue / rateValue) * 100) + (feeCents ?? 0);
  if (Math.abs(expected - Math.abs(amountCents)) > 1) return { foreign: null, notRead: true };
  return {
    foreign: { amount: originalValue.toFixed(2), currency: original[2]!, rate: rateValue.toString(), feeCents },
    notRead: false,
  };
}

function readExchange(text: string): BankRow["exchange"] {
  const m = /Währungen:\s*([\d.,]+)\s*([A-Z]{3})/.exec(text);
  const value = m ? decimal(m[1]!) : null;
  return m && value !== null ? { amount: value.toFixed(2), currency: m[2]! } : null;
}

const CASH_FEE = /Entgelt Karteneinsatz:\s*([\d.,]+)\s*EUR/;

function readCashFee(text: string): number | null {
  const m = CASH_FEE.exec(text);
  const value = m ? decimal(m[1]!) : null;
  return value === null ? null : Math.round(value * 100);
}

/** Such as "Entgelt Auslandseinsatz", or a card fee whose amount can't be read. */
function namesOtherCharge(text: string): boolean {
  return /entgelt/i.test(readCashFee(text) === null ? text : text.replace(CASH_FEE, ""));
}

/** "1.234,56" and "1,1247" use a decimal comma; "60.00" and "1.1247" a decimal point. */
function decimal(s: string): number | null {
  const n = Number(s.includes(",") ? s.replaceAll(".", "").replace(",", ".") : s);
  return Number.isFinite(n) ? n : null;
}

function toCents(amount: string): number {
  const negative = amount.startsWith("-");
  const [whole = "0", fraction = ""] = amount.replace("-", "").replaceAll(".", "").split(",");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return negative ? -cents : cents;
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}
