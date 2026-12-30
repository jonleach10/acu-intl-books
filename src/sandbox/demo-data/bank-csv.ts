// Writes made-up bookings in the bank's real CSV export format, which the import's parser reads
// (src/tools/import-bank-statement/formats/commerzbank.ts): UTF-8 with a byte order mark, CRLF line
// ends, ";" separated, no quoting, newest booking first and the pending ones on top. Copied from an
// earlier project and owned here. Pure.

import { type CalendarDate, formatDate } from "../../shared/dates";
import { COMMERZBANK_HEADER } from "../../tools/import-bank-statement/formats/commerzbank";
import { V } from "./bookings";

const BOM = String.fromCharCode(0xfeff);

/** One line of the export. A pending booking has no booking or value date; its text says when it was authorised. */
export interface CsvBooking {
  bookingDate: CalendarDate | null;
  valueDate: CalendarDate | null;
  /** The bank's transaction type: "Debit", "Transfer", "Interest/charges", "Cash deposit/withdrawal". */
  type: string;
  bookingText: string;
  /** Signed: a debit is negative. */
  amountCents: number;
  /** The bank's own category column. */
  category: string;
  sender: string;
  recipient: string;
  purpose: string;
}

/** The whole file for one account. Bookings come in any order; the file lists them as the bank does. */
export function bankCsv(account: string, bookings: readonly CsvBooking[]): string {
  const pending = bookings.filter((b) => b.bookingDate === null);
  // Newest first. Bookings of one day keep the reverse of the order given, as a later one is listed higher.
  const booked = bookings
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => b.bookingDate !== null)
    .sort((x, y) => dayKey(y.b.bookingDate!) - dayKey(x.b.bookingDate!) || y.i - x.i)
    .map(({ b }) => b);
  const lines = [...pending, ...booked].map((b) =>
    [
      b.bookingDate ? formatDate(b.bookingDate) : "",
      b.valueDate ? formatDate(b.valueDate) : "",
      b.type,
      b.bookingText,
      csvAmount(b.amountCents),
      "EUR",
      account,
      b.category,
      b.sender,
      b.recipient,
      b.purpose,
    ]
      .map(field)
      .join(";"),
  );
  return BOM + [COMMERZBANK_HEADER, ...lines].join("\r\n") + "\r\n";
}

/** A bank file as step 3 imported it. */
export interface BankExport {
  account: string;
  fileName: string;
  text: string;
}

/** A bank file with these bookings above its own. */
export function withOnTop(bank: BankExport, bookings: readonly CsvBooking[]): string {
  const [, ...old] = bank.text.split("\r\n");
  return bankCsv(bank.account, bookings) + old.join("\r\n");
}

/** The same file as another account would have it. */
export function fromAnotherAccount(bank: BankExport, text: string): string {
  return text.replaceAll(bank.account, `${bank.account.slice(0, -4)}4321`);
}

/** The same file once the bank words its newest `n` booked rows in another way. */
export function reworded(bank: BankExport, n: number): BankExport {
  let left = n;
  const lines = bank.text.split("\r\n").map((line, i) => {
    // The header, and a pending row, which has no booking date.
    if (i === 0 || line === "" || line.startsWith(";") || left === 0) return line;
    left--;
    const fields = line.split(";");
    fields[3] = `Zahlungsverkehr ${fields[3]}`;
    return fields.join(";");
  });
  return { ...bank, text: lines.join("\r\n") };
}

/** The new rows of the next file: one with a Category, and a bank fee, which needs no receipt. */
export const NEW_ROWS = [V.cafe, V.fees];

/** The bank's next file: the last one with two rows of today on top. */
export function nextFile(bank: BankExport, now: Date): string {
  const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  return withOnTop(
    bank,
    NEW_ROWS.map((v) => payment(v, today)),
  );
}

/** A payment to a demo vendor of its usual amount. */
export function payment(vendor: (typeof NEW_ROWS)[number], date: CalendarDate): CsvBooking {
  return {
    bookingDate: date,
    valueDate: date,
    type: "Transfer",
    bookingText: `${vendor.bank} End-To-End Reference:NOTPROVIDED`,
    amountCents: -vendor.typical,
    category: vendor.bankCategory,
    sender: "",
    recipient: vendor.bank,
    purpose: "",
  };
}

/** The export's amount: a decimal comma, no thousands mark, trailing zeros of the cents dropped ("-83,8", "-5"). */
export function csvAmount(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error(`Cents must be an integer, got ${cents}`);
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const fraction = String(abs % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return `${cents < 0 ? "-" : ""}${whole}${fraction === "" ? "" : `,${fraction}`}`;
}

/** The export never quotes, so a field may hold neither the separator, a line break nor a leading quote. */
function field(text: string): string {
  if (/[;\r\n]/.test(text) || text.startsWith('"'))
    throw new Error(`A bank CSV field cannot hold ${JSON.stringify(text)}`);
  return text;
}

function dayKey({ year, month, day }: CalendarDate): number {
  return year * 10_000 + month * 100 + day;
}
