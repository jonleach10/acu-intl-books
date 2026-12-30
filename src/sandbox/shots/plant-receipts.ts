// The receipts a scene of the Receipts screen goes through, made up on the demo's open bank lines of October: one that fits
// its line, one whose bank line has a tip on it, and one whose text can't be read. Each is a PDF in the inbox with its item
// on the Needs attention tab, and a picture of its page as the Mac draws it.

import { monthFolderPath, receiptsInboxPath, resolveDriveTarget } from "../../shared/config";
import { parseDate } from "../../shared/dates";
import { ITEM_COLUMNS, ITEMS_TAB, lineTexts, newLine, rowOf } from "../../shared/items/line";
import type { NamedLines } from "../../shared/items/named-lines";
import { noReceiptNote } from "../../shared/no-receipt";
import { localIso } from "../../shared/run-lock/record";
import { findHeader } from "../../shared/sheet-cells";
import type { ReceiptsOnThisMac } from "../../tools/receipts-inbox/receipt-look";
import { V, type Vendor } from "../demo-data/bookings";
import { demoPdf, TILL } from "../demo-data/pdf";
import { googleDown } from "../fakes/google-down";
import { FakeMacText } from "../fakes/mac-text";
import { memoryScanDisk } from "../fakes/scan-disk";
import { cell, type FakeSheets } from "../fakes/sheets";
import { tillReceipt } from "../fakes/till-receipt";
import type { FinishedDemo } from "../run";

export interface MadeReceipt {
  from: Vendor;
  /** The day it was bought. The bank booked it the day after. */
  date: string;
  bought: [what: string, amount: string][];
  total: string;
  /** Under the total: a tip, and what the card paid. */
  paid: [what: string, amount: string][];
  /** The bank lines that the reading step found for it; none when it couldn't be read, or was paid in cash. */
  lines: { booked: string; cents: number }[];
  inCash?: true;
}
export const MADE_RECEIPTS: readonly MadeReceipt[] = [
  {
    from: V.chemist,
    date: "07.10.2026",
    bought: [
      ["Pflaster", "3,49"],
      ["Seife 2x", "2,98"],
      ["Taschentücher", "4,76"],
    ],
    total: "11,23",
    paid: [["Kartenzahlung", "11,23"]],
    lines: [{ booked: "08.10.2026", cents: 1123 }],
  },
  {
    from: V.cafe,
    date: "09.10.2026",
    bought: [
      ["Suppe 2x", "11,80"],
      ["Tee 2x", "7,20"],
    ],
    total: "19,00",
    paid: [
      ["Trinkgeld", "2,60"],
      ["Kartenzahlung", "21,60"],
    ],
    lines: [{ booked: "10.10.2026", cents: 2160 }],
  },
  {
    from: { ...V.market, name: "Muster Blumen", street: "Musterplatz 5" },
    date: "29.10.2026",
    bought: [["Tulpen", "24,50"]],
    total: "24,50",
    paid: [["Kartenzahlung", "24,50"]],
    lines: [],
  },
];
/** The first of them, and two of months long gone. */
export const NEW_AND_OLDER_RECEIPTS: readonly MadeReceipt[] = [
  MADE_RECEIPTS[0]!,
  {
    from: { ...V.market, name: "Muster Blumen", street: "Musterplatz 5" },
    date: "14.03.2026",
    bought: [["Narzissen", "12,00"]],
    total: "12,00",
    paid: [["Kartenzahlung", "12,00"]],
    lines: [],
  },
  {
    from: V.cafe,
    date: "02.06.2026",
    bought: [["Limonade 3x", "9,60"]],
    total: "9,60",
    paid: [["Kartenzahlung", "9,60"]],
    lines: [],
  },
];
/** Two that have no line of their own at first: one fits two lines as well (`twinLine`), and one can't be read. */
export const RECEIPTS_TO_PLACE: readonly MadeReceipt[] = [
  {
    from: V.chemist,
    date: "26.10.2026",
    bought: [
      ["Shampoo", "4,95"],
      ["Zahnpasta 2x", "3,98"],
      ["Sonnencreme", "6,38"],
    ],
    total: "15,31",
    paid: [["Kartenzahlung", "15,31"]],
    lines: [
      { booked: "28.10.2026", cents: 1531 },
      { booked: "27.10.2026", cents: 1531 },
    ],
  },
  {
    from: V.market,
    date: "21.10.2026",
    bought: [
      ["Kartoffeln", "4,20"],
      ["Reis 5kg", "12,95"],
      ["Öl 2x", "14,00"],
    ],
    total: "31,15",
    paid: [["Kartenzahlung", "31,15"]],
    lines: [],
  },
];
/** One that fits a bank line, and one the bank never has a line for. */
export const ONE_PAID_IN_CASH: readonly MadeReceipt[] = [
  MADE_RECEIPTS[0]!,
  {
    from: { ...V.market, name: "Beispiel Kiosk", street: "Musterplatz 7" },
    date: "12.10.2026",
    bought: [
      ["Kaffee 2x", "5,20"],
      ["Brezel 2x", "3,20"],
    ],
    total: "8,40",
    paid: [
      ["Bar", "10,00"],
      ["Rückgeld", "1,60"],
    ],
    lines: [],
    inCash: true,
  },
];
/** Two paid in cash, for the scenes that file one on the Cash tab. */
export const TWO_PAID_IN_CASH: readonly MadeReceipt[] = [
  {
    from: V.bakery,
    date: "12.10.2026",
    bought: [
      ["Kaffee 2x", "5,55"],
      ["Brezel 2x", "3,33"],
    ],
    total: "8,88",
    paid: [
      ["Bar", "10,00"],
      ["Rückgeld", "1,12"],
    ],
    lines: [],
    inCash: true,
  },
  {
    // No vendor rule names it, so the admin types it.
    from: { ...V.market, name: "Muster Blumen", street: "Musterplatz 5" },
    date: "13.10.2026",
    bought: [["Astern", "6,66"]],
    total: "6,66",
    paid: [["Bar", "6,66"]],
    lines: [],
    inCash: true,
  },
];
/** A slip for something brought back, that couldn't be read. Its bank line is money in (`refundLine`). */
export const REFUND_TO_PLACE: readonly MadeReceipt[] = [
  {
    from: V.chemist,
    date: "17.10.2026",
    bought: [["Rückgabe Handcreme 3x", "14,27"]],
    total: "14,27",
    paid: [["Gutschrift auf Karte", "14,27"]],
    lines: [],
  },
];
const ACROSS = 30;
const OCTOBER = "(10) October 2026";

/**
 * The chemist's two last open lines of October are a day apart now, and took as much. Neither is in the bank's export as
 * it stands here, so nothing says which day the card was used for either.
 */
export function twinLine(finance: FakeSheets): void {
  const { row: twin, columns } = octoberLine(finance, ["26.10.2026", "€15.31", V.chemist.name]);
  const { row } = octoberLine(finance, ["17.10.2026", V.chemist.name]);
  row[columns[0]!] = cell("27.10.2026");
  twin[columns[0]!] = cell("28.10.2026");
  row[columns[1]!] = twin[columns[1]!]!;
}

/** October's line with these texts, and the column each is in. */
function octoberLine(finance: FakeSheets, texts: string[]) {
  const row = finance.tab(OCTOBER).grid.find((r) => texts.every((text) => r.some((c) => c.text === text)));
  if (row === undefined) throw new Error(`The demo has no line with ${texts.join(", ")}`);
  return { row, columns: texts.map((text) => row.findIndex((c) => c.text === text)) };
}

/**
 * Somebody mistyped the date in the bank lines of the first two receipts, on October's tab: one is in September now, and one
 * in 2025, a year with no open finance sheet.
 */
export function mistypedDates(finance: FakeSheets): void {
  for (const [date, vendor, typed] of [
    ["08.10.2026", V.chemist.name, "08.09.2026"],
    ["10.10.2026", V.cafe.name, "10.10.2025"],
  ] as const) {
    const { row, columns } = octoberLine(finance, [date, vendor]);
    row[columns[0]!] = cell(typed);
  }
}

/** A run marked the first two receipts' bank lines and the market's as needing none, for a Category put right since. */
export function oldMarks(finance: FakeSheets): void {
  const { grid } = finance.tab(OCTOBER);
  const { columns } = findHeader(
    grid.map((r) => r.map((c) => c.text)),
    ["Details", "Receipt"],
  );
  for (const texts of [
    ["08.10.2026", V.chemist.name],
    ["10.10.2026", V.cafe.name],
    ["22.10.2026", V.market.name],
  ]) {
    const { row } = octoberLine(finance, texts);
    row[columns.Receipt!] = cell("N/A");
    row[columns.Details!] = cell(noReceiptNote("bank fee"));
  }
}

/** An open line of the chemist is a refund of a day later. No payment in the import record is the same, so it's money in. */
export function refundLine(finance: FakeSheets): void {
  const { grid } = finance.tab(OCTOBER);
  const { columns } = findHeader(
    grid.map((r) => r.map((c) => c.text)),
    ["Date", "Vendor", "Category"],
  );
  const row = grid.find((r) => r[columns.Date!]!.text === "17.10.2026" && r[columns.Vendor!]!.text === V.chemist.name);
  if (row === undefined) throw new Error("The demo's October has no line to make a refund of");
  row[columns.Date!] = cell("18.10.2026");
  row[columns.Category!] = cell("refund");
}
/** The kinds of their items, by number. */
const [NO_ROW, UNSURE_MATCH, COULDNT_READ] = [2, 3, 4];

/** `workFolder` is the app's. Without `listed`, no run has seen them yet. Gives what reads and keeps receipts on its Mac. */
export async function plantReceipts(
  { fakes, ports, program, toolSpreadsheetId }: FinishedDemo,
  workFolder: string,
  receipts: readonly MadeReceipt[],
  { listed }: { listed: boolean },
): Promise<ReceiptsOnThisMac> {
  const { drive, disk } = fakes;
  const inbox = drive.addPath(receiptsInboxPath(program, resolveDriveTarget(program, {}), 2026));
  const { grid } = ports.sheet(toolSpreadsheetId).tab(ITEMS_TAB);
  const pictures: Record<string, Uint8Array> = {};
  for (const made of receipts) {
    const { from, date, total, lines, inCash } = made;
    const texts = printed(made);
    const isUnread = lines.length === 0 && !inCash;
    const page = { size: TILL, lines: texts.map((text) => ({ text })), faint: isUnread };
    const { id: fileId } = drive.putFile(inbox, scanName(date), await demoPdf(`Receipt of ${date}`, [page]));
    pictures[`${workFolder}/receipts/${fileId}.pdf#1`] = tillReceipt(texts, ACROSS);
    if (!listed) continue;
    const words = isUnread
      ? { what: `Scan from ${date}`, holds: { message: "No text was found on this receipt." } }
      : {
          what: `${from.name}, ${date}, €${total.replace(",", ".")}`,
          holds: {
            as: "choice",
            lines: lines.map(({ booked, cents }) => ({ tab: OCTOBER, date: booked, cents, place: 1 })),
            why: inCash ? "cash" : lines.length === 1 ? "confirm?" : "ambiguous",
          } satisfies NamedLines,
        };
    const kind = isUnread ? COULDNT_READ : inCash ? NO_ROW : UNSURE_MATCH;
    const item = newLine(
      {
        key: { kind, subject: { type: "file", fileId }, fingerprint: null },
        month: parseDate(date),
        where: "Receipts inbox",
        waitFrom: null,
        ...words,
      },
      localIso(ports.now(), 0),
    );
    grid.push(rowOf(lineTexts(item), ITEM_COLUMNS).map((text) => cell(text)));
  }
  return { mac: new FakeMacText({}, pictures), disk: memoryScanDisk(disk) };
}

/** Drive doesn't give the second of the three receipts, and the Mac's reader never gets through the third. */
export function slowAndMissing({ fakes: { drive } }: FinishedDemo, onMac: ReceiptsOnThisMac): ReceiptsOnThisMac {
  const [, missing, slow] = MADE_RECEIPTS.map(({ date }) => drive.files.find((f) => f.name === scanName(date))!.id);
  const { download } = drive;
  drive.download = async (fileId, path) => {
    if (fileId === missing) throw googleDown("sandbox-drive");
    await download.call(drive, fileId, path);
  };
  const { mac } = onMac;
  return {
    ...onMac,
    mac: {
      read: (path) => (path.endsWith(`/${slow}.pdf`) ? new Promise(() => {}) : mac.read(path)),
      draw: (path, page) => mac.draw(path, page),
    },
    waitMs: 500,
  };
}

/** October's folder goes by another name, so the next filing in that month makes one. */
export function renameOctobersFolder({ fakes: { drive }, program }: FinishedDemo): void {
  const id = drive.addPath(monthFolderPath(program, resolveDriveTarget(program, {}), 2026, 10));
  const folder = drive.folders.find((f) => f.id === id)!;
  folder.name = `${folder.name} (old)`;
}

/** Another Mac made a second folder for October, and one of the month's receipts lies in it. */
export async function secondOctoberFolder({ fakes: { drive }, program }: FinishedDemo): Promise<void> {
  const older = drive.addPath(monthFolderPath(program, resolveDriveTarget(program, {}), 2026, 10));
  const { parentId, name } = drive.folders.find((f) => f.id === older)!;
  const newer = await drive.createFolder(parentId, name);
  const [filed] = await drive.listFiles(older);
  await drive.moveFile(filed!.id, { from: older, to: newer, name: filed!.name });
}

const scanName = (date: string): string => `Scan of ${date}.pdf`;

function printed({ from, date, bought, total, paid }: MadeReceipt): string[] {
  const rule = "-".repeat(ACROSS);
  const row = ([what, amount]: [string, string]) => what + amount.padStart(ACROSS - what.length);
  return [
    ...[from.name, from.street, rule],
    ...bought.map(row),
    ...[rule, row(["Summe EUR", total]), ...paid.map(row), date, rule, "Vielen Dank"],
  ];
}
