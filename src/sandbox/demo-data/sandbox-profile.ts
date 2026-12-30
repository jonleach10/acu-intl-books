// The `sandbox` profile: two months of a program's account with every awkward case planted beside
// random everyday purchases. The planted rows have fixed amounts; the filler rows draw theirs from a PRNG
// seeded by month, and no two rows or documents ever share an amount by chance, so the only ties are
// the planted ones.
//
// Everything here is invented. The vendors are plainly fictional ("Muster", "Beispiel", "Fiktiv"), the
// one account's IBAN starts with DE00, which no real German account has, and people are named by role.
// Amazon appears only as the Amazon channel the tools already model. Nothing is seeded from a real file.

import type { CalendarDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import { pageNames } from "../../tools/receipts-inbox/split";
import { bankCsv } from "./bank-csv";
import {
  type Booking,
  CATEGORIES,
  EXCHANGE_DESK,
  OFF_ACCOUNT,
  UNRULED_EXCHANGE_DESK,
  V,
  type Vendor,
  WEB_SHOP,
  aliasTable,
  bankFee,
  card,
  cashWithdrawal,
  clock,
  currencyExchange,
  directDebit,
  pad,
  pendingCard,
  plantedBooking,
  transferIn,
} from "./bookings";
import { DEMO_RECORD_PROGRAM } from "./details";
import { type Purchase, cashRecord, md5, readingOf, tillPage, tillReceipt } from "./documents";
import { type AmazonDoc, type AmazonOrder, type AmazonTx, amazonRecording, totalOf } from "./amazon";
import { type Invoice, type InvoicePaper, type Ticket, demoGmail, invoicePdf, invoiceReading } from "./gmail";
import { demoPdf } from "./pdf";
import { type Random, randomFor } from "./random";
import { startingSheet } from "./sheet";
import type { DemoData, DemoDocument, DemoScan, PlantedCase, PlantedCaseId } from "./types";

const YEAR = 2026;
const MONTHS = [9, 10];
const IMPORT_START: CalendarDate = { year: YEAR, month: 9, day: 1 };
const TODAY: CalendarDate = { year: YEAR, month: 11, day: 2 };
/** Check digits 00 are never valid, so this can't be a real account. */
export const DEMO_IBAN = "DE00000000000000000042";
const PERSONAL_CARD = "0007";
const GMAIL_LABEL = "To process";
const FILLER: readonly Vendor[] = [V.market, V.bakery, V.office, V.chemist];
const FILLER_PER_MONTH = 8;
/** A batch scan of the last receipts, for `split`. */
const BATCH = "Scan 2026-10-30.pdf";
const BATCH_PAGES = 3;

/** Amounts in use, so no filler row ever shares an amount with another row or document. */
class Amounts {
  private readonly used = new Set<number>();

  /** Positive cents, used once. */
  take(cents: number): number {
    if (this.used.has(cents)) throw new Error(`The demo amount ${cents} is used twice`);
    this.used.add(cents);
    return cents;
  }

  /** Positive cents used more than once on purpose (the ambiguous pair, the monthly fee). */
  share(cents: number): number {
    this.used.add(cents);
    return cents;
  }

  /** Around `typical`, moved on by a few cents until unused. */
  fresh(typical: number, random: Random): number {
    let cents = Math.round((typical * random.int(6000, 14000)) / 10_000);
    while (this.used.has(cents)) cents += 7;
    return this.take(cents);
  }
}

const SELLER = "Fiktiv Versandhandel GmbH";

function amazonOrder(orderId: string, documents: AmazonDoc[]): AmazonOrder {
  return { orderId, documents };
}

/** An invoice of [name, quantity, gross line total] items, less a discount. */
function invoiceDoc(
  id: string,
  number: string,
  seller: string,
  date: CalendarDate,
  items: [string, number, number][],
  discountCents = 0,
): AmazonDoc {
  return {
    id,
    kind: "invoice",
    number,
    seller,
    date,
    items: { items: items.map(([name, quantity, grossCents]) => ({ name, quantity, grossCents })), discountCents },
  };
}

const sep = (day: number): CalendarDate => ({ year: YEAR, month: 9, day });
const oct = (day: number): CalendarDate => ({ year: YEAR, month: 10, day });

export async function sandboxProfile(seed: number): Promise<DemoData> {
  const amounts = new Amounts();
  const bookings: Booking[] = [];
  const book = (b: Booking): Booking => {
    bookings.push(b);
    return b;
  };
  const planted: PlantedCase[] = [];
  const plant = (
    id: PlantedCaseId,
    expect: string,
    parts: { bank?: Booking[]; documents?: string[]; amazonOrders?: string[] },
  ): void => {
    planted.push({
      id,
      expect,
      bank: (parts.bank ?? []).map(plantedBooking),
      documents: parts.documents ?? [],
      amazonOrders: parts.amazonOrders ?? [],
    });
  };

  // Planted rows first, at fixed amounts, so the filler never collides with them.
  book(transferIn(V.society, sep(1), amounts.take(150_000), "Erloes Bastelmarkt 2026", "E.V."));
  const fees: Booking[] = [];
  for (const month of MONTHS) {
    book(
      directDebit(
        V.utility,
        { year: YEAR, month, day: 15 },
        -amounts.share(8400),
        `MSW-2026-${pad(month)}`,
        `Abschlag Strom ${pad(month)}/2026`,
      ),
    );
    fees.push(book(bankFee({ year: YEAR, month, day: 30 }, -amounts.share(860))));
  }
  const withdrawal = book(cashWithdrawal(sep(10), -amounts.take(10_000), "13:19:24"));
  // Kind 10's carry-over: cash withdrawn on September's second-last day, spent on both sides of the month end.
  const lateWithdrawal = book(cashWithdrawal(sep(29), -amounts.take(6000), "17:42:10"));
  const carriedOver: [CalendarDate, Vendor, number, string][] = [
    [sep(30), OFF_ACCOUNT.florist, amounts.take(2450), "flowers for the table"],
    [oct(2), OFF_ACCOUNT.copyShop, amounts.take(3550), "copies for the song sheets"],
  ];
  // The ambiguous pair: both bought on one day, the second booked days later, so neither the bank's purchase date
  // nor twins (one receipt, two rows) can choose.
  const cafeCents = amounts.share(1850);
  const cafeRows = [
    book(card(V.cafe, sep(13), "12:31:05", 1, -cafeCents)),
    book(card(V.cafe, sep(13), "16:02:44", 3, -cafeCents)),
  ];
  // The same shape bought on two days: the bank's purchase date files the receipt on the row bought on its date.
  const tieCents = amounts.share(2160);
  const tieRows = [
    book(card(V.cafe, oct(8), "13:05:12", 1, -tieCents)),
    book(card(V.cafe, oct(9), "15:40:03", 1, -tieCents)),
  ];
  // Twins: two receipts and two rows of one vendor and amount, all bought on one day and booked on two, so twins
  // file them one to one.
  const twinCents = amounts.share(1240);
  const twinPurchases: Purchase[] = [
    { vendor: V.bakery, date: oct(14), time: "08:12:40", cents: twinCents, paidBy: "card" },
    { vendor: V.bakery, date: oct(14), time: "15:47:09", cents: twinCents, paidBy: "card" },
  ];
  const twinRows = twinPurchases.map((p, i) => book(card(p.vendor, p.date, p.time, i + 1, -p.cents)));
  // A receipt paid by transfer, not booked yet, whose amount's one row in its window is another vendor's card
  // payment: the vendor doesn't agree, so it goes to a person instead of filing by amount.
  const transfer: Purchase = {
    vendor: OFF_ACCOUNT.printer,
    date: oct(19),
    time: "11:03:27",
    cents: amounts.take(4720),
    paidBy: "transfer",
  };
  const strangerRow = book(card(V.hardware, oct(20), "10:14:22", 1, -transfer.cents));
  // The emailed documents' payments: a ticket by card, and an invoice paid by direct debit.
  const ticket: Ticket = {
    vendor: V.rail,
    date: "13.10.2026",
    dateHeader: "Tue, 13 Oct 2026 07:56:02 +0200",
    cents: amounts.take(3890),
    route: "Musterstadt - Beispielstadt",
    sender: "Beispielbahn <tickets@beispielbahn.example>",
  };
  book(card(V.rail, oct(13), "07:55:10", 1, -ticket.cents));
  const invoice: Invoice = {
    vendor: V.software,
    number: "FS-2026-10-0001",
    date: "01.10.2026",
    dateHeader: "Thu, 1 Oct 2026 08:00:00 +0200",
    cents: amounts.take(5900),
    line: "Lizenz Oktober 2026",
    sender: '"Fiktiv Software GmbH" <rechnung@fiktiv-software.example>',
  };
  book(directDebit(V.software, oct(5), -invoice.cents, invoice.number, `Rechnung ${invoice.number} ${invoice.line}`));

  // Amazon: four orders that a run settles. The two it leaves for a person are further down. The bank books a charge a
  // few days after Amazon takes it, with the order ID in its text, which the import puts in Reference.
  const paper = amazonOrder("305-0000901-0000001", [
    invoiceDoc("inv-0001", "DE-FV-2026-0901", SELLER, sep(4), [["Druckerpapier A4, 5 Pakete", 1, 2499]]),
  ]);
  const kettle = amazonOrder("305-0000902-0000002", [
    invoiceDoc("inv-0002", "DE-FV-2026-0902", SELLER, sep(10), [["Wasserkocher 1,7 l", 1, 3999]]),
    {
      id: "cn-0001",
      kind: "credit-note",
      number: "DE-FV-GS-2026-0011",
      seller: SELLER,
      date: oct(9),
      refundCents: 1500,
    },
  ]);
  // A split shipment from two sellers, paid in one charge.
  const desk = amazonOrder("305-0001001-0000003", [
    invoiceDoc("inv-0003", "DE-FV-2026-1001", SELLER, oct(6), [["Schreibtischlampe", 1, 1999]]),
    invoiceDoc("inv-0004", "DE-MH-2026-0417", "Muster Handel GmbH", oct(6), [["Verlängerungskabel 3 m", 2, 2450]]),
  ]);
  const stationery = amazonOrder("305-0001002-0000004", [
    invoiceDoc(
      "inv-0005",
      "DE-FV-2026-1002",
      SELLER,
      oct(20),
      [
        ["Notizblöcke A5", 3, 1197],
        ["Kugelschreiber blau", 10, 1490],
      ],
      300,
    ),
  ]);
  /** A charge of an order: `part` of it, or the sum of its invoices. */
  const amazonCharge = (
    order: AmazonOrder,
    taken: CalendarDate,
    time: string,
    bookedAfter: number,
    part?: number,
  ): { tx: AmazonTx; row: Booking } => {
    const cents = amounts.take(
      part ?? order.documents.filter((d) => d.kind === "invoice").reduce((sum, d) => sum + totalOf(d.items!), 0),
    );
    return {
      tx: { date: taken, amountCents: -cents, orderId: order.orderId },
      row: book(card(V.amazon, taken, time, bookedAfter, -cents, order.orderId)),
    };
  };
  const charges = [
    amazonCharge(paper, sep(4), "10:12:45", 3),
    amazonCharge(kettle, sep(10), "21:03:17", 1),
    amazonCharge(desk, oct(6), "09:44:02", 2),
    amazonCharge(stationery, oct(20), "14:30:59", 2),
  ];
  const refundCents = amounts.take(1500);
  const refundRow = book(transferIn(V.amazon, oct(12), refundCents, `Erstattung ${kettle.orderId}`));

  const faded: Purchase = {
    vendor: V.market,
    date: oct(21),
    time: "18:20:31",
    cents: amounts.take(3115),
    paidBy: "card",
  };
  const fadedRow = book(card(faded.vendor, faded.date, faded.time, 1, -faded.cents));
  // A second faint one, a month earlier, so the readings hold more than one unreadable scan.
  const pale: Purchase = {
    vendor: V.office,
    date: sep(22),
    time: "17:48:26",
    cents: amounts.take(4185),
    paidBy: "card",
  };
  const paleRow = book(card(pale.vendor, pale.date, pale.time, 1, -pale.cents));
  const waiting: Purchase = {
    vendor: V.hardware,
    date: oct(30),
    time: "11:42:09",
    cents: amounts.take(5430),
    paidBy: "card",
  };
  const waitingRow = book(pendingCard(waiting.vendor, waiting.date, waiting.time.slice(0, 5), -waiting.cents));
  // Off the account: no bank row, but their amounts stay unique too.
  const personal: Purchase = {
    vendor: OFF_ACCOUNT.bookshop,
    date: oct(17),
    time: "15:12:40",
    cents: amounts.take(2780),
    paidBy: "card",
    card: PERSONAL_CARD,
  };
  const kioskCents = amounts.take(2340);
  const stallCents = amounts.take(7660);
  // Month status: a booking within the receipt wait of the clock, with no receipt anywhere, so it waits; and
  // one of the chemist, whose vendor rule gives no Category, so it needs the admin. Fixed, so every seed has both.
  const recentRow = book(card(V.office, oct(28), "10:05:37", 1, -amounts.take(2940)));
  const noCategoryRow = book(card(V.chemist, oct(16), "17:21:08", 1, -amounts.take(1427)));
  // A web-shop order whose own alias gives no Category, so the import leaves it empty and fill-categories fills
  // it from the vendor's alias. In September, with no receipt. Fixed, so every seed has it.
  const webShopRow = book(card(WEB_SHOP, sep(17), "14:26:51", 1, -amounts.take(WEB_SHOP.typical)));
  // Dollars bought at a desk with a vendor rule, and some sold back at one with none. Both after the bank fee on
  // September's last day, so they are the tab's last rows and no other row moves.
  const ruledExchange = book(currencyExchange(EXCHANGE_DESK, sep(30), -amounts.take(EXCHANGE_DESK.typical), 20_000));
  const unruledExchange = book(
    currencyExchange(UNRULED_EXCHANGE_DESK, sep(30), amounts.take(UNRULED_EXCHANGE_DESK.typical), 7000),
  );
  // Amazon charges a run can't settle: it proposes the invoices that add up to them, and a person picks. Booked after
  // everything else on September's last day, so no other row moves, and past the receipt wait. Each amount is more than
  // the filler ever draws, so no filler amount moves either.
  // One charge of €62.45: the first two invoices add up to it, the third is left over, and the fourth has no amount.
  const folders = amazonOrder("305-0000903-0000005", [
    invoiceDoc("inv-0006", "DE-FV-2026-0903", SELLER, sep(28), [["Aktenordner, 10 Stück", 1, 3650]]),
    invoiceDoc("inv-0007", "DE-MH-2026-0398", "Muster Handel GmbH", sep(28), [["Schreibtischunterlage", 1, 2595]]),
    invoiceDoc("inv-0008", "DE-FV-2026-0904", SELLER, sep(28), [["Haftnotizen", 6, 1290]]),
    { id: "inv-0009", kind: "invoice", number: "BV-0000117", seller: "Beispiel Versand", date: sep(28) },
  ]);
  // Two charges, €71.90 and €98.40: the first is the first two invoices or the next two, the second is the rest.
  const meetingRoom = amazonOrder("305-0000904-0000006", [
    invoiceDoc("inv-0010", "DE-FV-2026-0905", SELLER, sep(28), [["Whiteboard-Marker, 12 Stück", 1, 2790]]),
    invoiceDoc("inv-0011", "DE-FV-2026-0906", SELLER, sep(28), [["Tischventilator", 1, 4400]]),
    invoiceDoc("inv-0012", "DE-MH-2026-0399", "Muster Handel GmbH", sep(28), [["Mehrfachsteckdose", 1, 3295]]),
    invoiceDoc("inv-0013", "DE-MH-2026-0400", "Muster Handel GmbH", sep(28), [["Wanduhr", 1, 3895]]),
    invoiceDoc("inv-0014", "DE-FV-2026-0907", SELLER, sep(28), [["Locher", 1, 2650]]),
  ]);
  const foldersCharge = amazonCharge(folders, sep(28), "11:20:14", 2, 6245);
  const meetingCharges = [
    amazonCharge(meetingRoom, sep(28), "16:45:33", 2, 7190),
    amazonCharge(meetingRoom, sep(29), "09:02:51", 1, 9840),
  ];
  const amazonFiles = await amazonRecording(
    { year: YEAR, month: 8, day: 1 },
    [
      ...charges.map((c) => c.tx),
      { date: oct(9), amountCents: refundCents, orderId: kettle.orderId },
      foldersCharge.tx,
      ...meetingCharges.map((c) => c.tx),
    ],
    [paper, kettle, desk, stationery, folders, meetingRoom],
  );

  // Free reading's cases, all booked after October's bank fee, so they are the tab's last rows and no other row moves.
  // Their amounts lie outside the filler's, so no filler amount moves either.
  // A receipt that prints whole euros, "48,-".
  const wholeEuros: Purchase = {
    vendor: V.hardware,
    date: oct(29),
    time: "09:31:15",
    cents: amounts.take(4800),
    paidBy: "card",
    wholeEuros: true,
  };
  const wholeEurosRow = book(card(wholeEuros.vendor, wholeEuros.date, wholeEuros.time, 1, -wholeEuros.cents));
  // One small amount at two vendors on one day: only the vendor on the receipt tells the rows apart.
  const small: Purchase = {
    vendor: V.cafe,
    date: oct(29),
    time: "10:12:33",
    cents: amounts.share(250),
    paidBy: "card",
  };
  const smallRows = [small.vendor, V.bakery].map((v) => book(card(v, small.date, small.time, 1, -small.cents)));
  // A receipt whose own payment isn't on the sheet, and whose amount's one row is another vendor's.
  const misfit: Purchase = {
    vendor: V.chemist,
    date: oct(29),
    time: "11:48:20",
    cents: amounts.take(5120),
    paidBy: "card",
  };
  const misfitRow = book(card(V.rail, oct(29), "12:05:41", 1, -misfit.cents));
  // A paper invoice with the vendor's bank details at its foot, paid by direct debit.
  const metered: InvoicePaper = {
    vendor: V.utility,
    number: "MSW-2026-1010",
    date: "26.10.2026",
    cents: amounts.take(6730),
    line: "Nachzahlung Strom",
    foot: [`IBAN ${DEMO_IBAN}`],
  };
  const meteredRow = book(
    directDebit(metered.vendor, oct(30), -metered.cents, metered.number, `Rechnung ${metered.number} ${metered.line}`),
  );

  // The filler: everyday card payments, about two in three with a receipt.
  const receipts: Purchase[][] = [];
  for (const month of MONTHS) {
    const random = randomFor(seed, YEAR, month);
    const withReceipt: Purchase[] = [];
    for (let i = 0; i < FILLER_PER_MONTH; i++) {
      const vendor = random.pick(FILLER);
      const purchase: Purchase = {
        vendor,
        date: { year: YEAR, month, day: random.int(1, 26) },
        time: clock(random),
        cents: amounts.fresh(vendor.typical, random),
        paidBy: "card",
      };
      book(card(vendor, purchase.date, purchase.time, random.int(1, 2), -purchase.cents));
      if (i % 3 !== 2) withReceipt.push(purchase);
    }
    receipts.push(withReceipt.sort((a, b) => a.date.day - b.date.day));
  }
  const [sepReceipts = [], octReceipts = []] = receipts;
  const batchPurchases = octReceipts.slice(-BATCH_PAGES);

  // The scans, named as the scanner numbers them.
  const scans: DemoScan[] = [];
  const documents: DemoDocument[] = [];
  const addScan = (bytes: Uint8Array, reading: DemoDocument["reading"], time?: string): string => {
    const name = `Scan ${pad(scans.length + 1, 4)}.pdf`;
    scans.push({ name, folder: "inbox", bytes, md5: md5(bytes) });
    documents.push({ name, source: "scan", reading, ...(time === undefined ? {} : { time }) });
    return name;
  };
  const scan = async (p: Purchase, opts: { faint?: boolean } = {}): Promise<string> =>
    addScan(
      await tillReceipt(p, opts.faint),
      opts.faint ? { unreadable: "The print is too faint to read" } : readingOf(p),
      p.time,
    );

  const cafeReceipt: Purchase = { vendor: V.cafe, date: sep(13), time: "12:31:05", cents: cafeCents, paidBy: "card" };
  const sepNames: string[] = [];
  for (const p of sepReceipts) sepNames.push(await scan(p));
  const cafeName = await scan(cafeReceipt);
  const tieReceipt: Purchase = { vendor: V.cafe, date: oct(8), time: "13:05:12", cents: tieCents, paidBy: "card" };
  const tieName = await scan(tieReceipt);
  const twinNames: string[] = [];
  for (const p of twinPurchases) twinNames.push(await scan(p));
  const transferName = await scan(transfer);
  const personalName = await scan(personal);
  for (const p of octReceipts.slice(0, -BATCH_PAGES)) await scan(p);
  const fadedName = await scan(faded, { faint: true });
  const paleName = await scan(pale, { faint: true });
  const waitingName = await scan(waiting);
  // The same file again: scanned and uploaded twice.
  const kept = scans.find((s) => s.name === sepNames[0])!;
  const copyName = `Scan ${pad(scans.length + 1, 4)}.pdf`;
  scans.push({ ...kept, name: copyName, bytes: kept.bytes.slice() });
  documents.push({ ...documents.find((d) => d.name === kept.name)!, name: copyName, duplicateOf: kept.name });

  const wholeEurosName = await scan(wholeEuros);
  const smallName = await scan(small);
  const misfitName = await scan(misfit);
  const meteredName = addScan(await invoicePdf(metered), invoiceReading(metered));

  const batchBytes = await demoPdf(
    "Batch scan",
    batchPurchases.map((p) => tillPage(p)),
  );
  scans.push({ name: BATCH, folder: "inbox-parent", bytes: batchBytes, md5: md5(batchBytes) });
  pageNames(BATCH, batchPurchases.length).forEach((name, i) =>
    documents.push({
      name,
      source: "batch-page",
      reading: readingOf(batchPurchases[i]!),
      time: batchPurchases[i]!.time,
    }),
  );

  const stall = await cashRecord(
    {
      kind: "cash-payment",
      vendor: OFF_ACCOUNT.stall.name,
      date: "19.09.2026",
      amount: formatMoney(stallCents),
      paidBy: "cash",
      lines: ["Fruit and vegetables for the open day, from a market stall that gives no receipts."],
    },
    TODAY,
    DEMO_RECORD_PROGRAM,
  );
  documents.push({ name: stall.record.name, source: "record", reading: stall.reading });

  const email = await demoGmail(GMAIL_LABEL, invoice, ticket);
  documents.push(...email.documents);

  plant(
    "ambiguous-match",
    "`file` lists the receipt under need you (ambiguous): two rows of its vendor and amount lie inside its window, both bought on its date, so neither is attached.",
    {
      bank: cafeRows,
      documents: [cafeName],
    },
  );
  plant(
    "purchase-date-tie",
    "Two rows of the receipt's vendor and amount lie inside its window, bought on two days: `file` files it on the row bought on its date (the bank's purchase date) and leaves the other open.",
    {
      bank: tieRows,
      documents: [tieName],
    },
  );
  plant(
    "twin-receipts",
    "Two receipts and two rows of one vendor and amount, all bought on one day: `file` files them as twins, one receipt to each row, in Drive name and sheet order.",
    {
      bank: twinRows,
      documents: twinNames,
    },
  );
  plant(
    "transfer-vendor-disagrees",
    'A receipt paid by transfer whose one row of its amount in its window is another vendor\'s: `file` lists it under "Invoice or transfer: the vendor does not agree", and the row keeps no receipt.',
    {
      bank: [strangerRow],
      documents: [transferName],
    },
  );
  plant(
    "waiting-receipt",
    "`file` lists the receipt as waiting: its payment is pending in the CSV, so the import leaves the row out.",
    {
      bank: [waitingRow],
      documents: [waitingName],
    },
  );
  plant(
    "personal-card",
    `\`file\` lists the receipt as "Personal card?" and leaves it in the inbox: card ${PERSONAL_CARD} is in personalCards, so it never files by itself, and only a person moves it.`,
    { documents: [personalName] },
  );
  plant(
    "duplicate-scan",
    "The second scan is the same file, marked duplicateOf the first: `file` files the first and leaves the copy in the inbox.",
    {
      documents: [kept.name, copyName],
    },
  );
  plant(
    "unreadable-scan",
    "Two faint scans, each of a payment on the sheet. The fake reader answers unreadable for both: `file` lists each under need you, and their rows keep no receipt.",
    {
      bank: [fadedRow, paleRow],
      documents: [fadedName, paleName],
    },
  );
  plant(
    "bank-fee",
    "The import gives each fee the Bank Fees Category, and mark-no-receipt writes N/A: no receipt is needed.",
    { bank: fees },
  );
  plant(
    "cash-withdrawal",
    "The import gives it CASH WITHDRAW, mark-no-receipt writes N/A, and cash-balance pairs it with the Cash tab's withdrawal.",
    {
      bank: [withdrawal],
    },
  );
  plant(
    "cash-payment-record",
    "A labelled record for a cash payment at a market stall: `file` lists it under Paid in cash and leaves it in the inbox, and cash-balance counts it, so the cash withdrawn is all accounted for.",
    { documents: [stall.record.name] },
  );
  plant(
    "cash-carry-over",
    "Cash withdrawn on 29.09 and spent on 30.09 and 02.10, each on the Cash tab with its receipt: the months screen gives October no cash note, and September's unaccounted cash is only the waiting record's.",
    { bank: [lateWithdrawal] },
  );
  plant(
    "combined-invoices",
    "Two invoices of one order sum exactly to its one charge: amazon-receipts merges them into one PDF (case combined).",
    {
      bank: [charges[2]!.row],
      amazonOrders: [desk.orderId],
    },
  );
  plant(
    "discount-split",
    "One invoice with a promotion over two items: amazon-receipts shares the discount over the items in whole cents and lists them.",
    {
      bank: [charges[3]!.row],
      amazonOrders: [stationery.orderId],
    },
  );
  plant(
    "refund",
    "An Amazon credit, which the import gives the refund Category: amazon-receipts files the order's credit note on it (case refund).",
    {
      bank: [refundRow],
      amazonOrders: [kettle.orderId],
    },
  );

  plant(
    "recent-no-receipt",
    "Booked within the receipt wait of the run's clock, with no receipt yet: the months screen counts it as Waiting, not Needs You.",
    { bank: [recentRow] },
  );
  plant(
    "no-category",
    "Its vendor rule gives no Category, so the import and fill-categories leave it empty: the months screen counts it as Needs You at once, receipt or not.",
    { bank: [noCategoryRow] },
  );
  plant(
    "category-filled",
    "Its own alias names the vendor but gives no Category, so the import leaves the Category empty: fill-categories pairs the row with its bank line and fills the Category from the vendor's alias, one logged Change.",
    { bank: [webShopRow] },
  );
  plant(
    "exchange-with-rule",
    "Foreign cash bought at a desk with a vendor rule: the import gives the currency exchange the rule's Category, so nobody has to type one.",
    { bank: [ruledExchange] },
  );
  plant(
    "exchange-without-rule",
    "Foreign cash sold back at a desk with no vendor rule: the import and fill-categories leave the Category empty, though it is money in, so the months screen counts it as Needs You.",
    { bank: [unruledExchange] },
  );

  plant(
    "whole-euro-total",
    "A receipt that prints its total in whole euros, `48,-`: free reading suggests its row, and `file` files it there.",
    { bank: [wholeEurosRow], documents: [wholeEurosName] },
  );
  plant(
    "same-amount-two-vendors",
    "Two open rows of one small amount and day, at two vendors: free reading suggests the row of the vendor the receipt names, `file` files it there, and the other row stays open.",
    { bank: smallRows, documents: [smallName] },
  );
  plant(
    "vendor-not-the-rows",
    "A receipt whose amount fits only another vendor's row: free reading suggests no row, since the vendor's name isn't on the receipt. `file` files a card receipt on the one row of its amount whatever its vendor, as it does today.",
    { bank: [misfitRow], documents: [misfitName] },
  );
  plant(
    "invoice-with-iban",
    "A paper invoice paid by direct debit, with the vendor's IBAN at its foot: free reading suggests its row, `file` files it there, and the IBAN is in no report.",
    { bank: [meteredRow], documents: [meteredName] },
  );

  plant(
    "invoice-proposal",
    "Two of an order's four invoices add up to its one charge, one is left over and one shows no amount: amazon-receipts proposes the pair, names the other two, and leaves the row empty for a person.",
    { bank: [foldersCharge.row], amazonOrders: [folders.orderId] },
  );
  plant(
    "invoice-proposal-two-ways",
    "Two charges of one order whose five invoices split between them in two ways: amazon-receipts proposes both ways and leaves both rows empty for a person.",
    { bank: meetingCharges.map((c) => c.row), amazonOrders: [meetingRoom.orderId] },
  );

  return {
    profile: "sandbox",
    seed,
    config: {
      vendorName: V.amazon.name,
      personalCards: [PERSONAL_CARD],
      matchWindowDays: 7,
      gmailLabel: GMAIL_LABEL,
      now: "2026-11-02T09:00:00.000Z",
      today: "02.11.2026",
      year: YEAR,
      months: MONTHS,
    },
    bank: { fileName: `${DEMO_IBAN}_EUR_02-11-2026_0900.csv`, text: bankCsv(DEMO_IBAN, bookings) },
    aliases: aliasTable(),
    sheet: startingSheet({
      year: YEAR,
      existingMonths: [9],
      categories: CATEGORIES,
      importStart: IMPORT_START,
      account: DEMO_IBAN,
      cash: [
        {
          date: withdrawal.bookingDate!,
          vendor: V.atm.name,
          amountCents: -withdrawal.amountCents,
          kind: "withdrawal",
          details: "",
          receipt: "",
        },
        {
          date: sep(12),
          vendor: OFF_ACCOUNT.kiosk.name,
          amountCents: kioskCents,
          kind: "payment",
          details: "drinks for the open day",
          receipt: "Paper receipt in the cash box",
        },
        {
          date: lateWithdrawal.bookingDate!,
          vendor: V.atm.name,
          amountCents: -lateWithdrawal.amountCents,
          kind: "withdrawal",
          details: "",
          receipt: "",
        },
        ...carriedOver.map(([date, vendor, amountCents, details]) => ({
          date,
          vendor: vendor.name,
          amountCents,
          kind: "payment" as const,
          details,
          receipt: "Paper receipt in the cash box",
        })),
      ],
    }),
    scans,
    records: [stall.record],
    gmail: email.gmail,
    amazon: { files: amazonFiles },
    documents,
    planted,
  };
}
