// The app over a program's receipt folders, its finance sheet and its needs-attention list, on the fakes, with what the
// Mac's reader makes of each picture, and a count of every call to Google. Synthetic data only.

import type { ItemLine } from "../../src/shared/items/line";
import {
  ITEM_COLUMNS,
  ITEMS_TAB,
  type LineToWrite,
  lineTexts,
  newLine,
  readLines,
  rowOf,
} from "../../src/shared/items/line";
import { formatKey, itemIdOf } from "../../src/shared/items/key";
import type { DriveFile } from "../../src/shared/google/drive";
import { bankStatementsPath, monthFolderPath, receiptsInboxPath, resolveDriveTarget } from "../../src/shared/config";
import type { MacTextResult } from "../../src/shared/reading/mac-text";
import { FakeMacText } from "../../src/sandbox/fakes/mac-text";
import { memoryScanDisk } from "../../src/sandbox/fakes/scan-disk";
import { cell, sheetRow } from "../../src/sandbox/fakes/sheets";
import type { RawReading } from "../../src/tools/receipts-inbox/manifest";
import type { ReceiptsOnThisMac } from "../../src/tools/receipts-inbox/receipt-look";
import {
  changesTo,
  contentMark,
  NOTHING_STORED,
  readStored,
  type StoredScan,
} from "../../src/tools/receipts-inbox/stored-scan";
import { bankCsv, type CsvBooking } from "../../src/sandbox/demo-data/bank-csv";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../../src/shared/settings";
import { type Built, buildApp, demoFakes, FINANCE, get, PROGRAM, TOOL } from "./app-context";
import { ACCOUNT } from "./bank-import";
import { CATEGORIES, GRID, type Rows, rulesNow, tabCells } from "./rule-tabs";
import { filledCell } from "../amazon-receipts-fakes";

export const OCTOBER = "(10) October 2026";
export const NOVEMBER = "(11) November 2026";
const TARGET = resolveDriveTarget(PROGRAM, {});
const INBOX = receiptsInboxPath(PROGRAM, TARGET, 2026);
export const FOLDERS = {
  inbox: INBOX,
  october: monthFolderPath(PROGRAM, TARGET, 2026, 10),
  duplicates: [...INBOX.slice(0, -1), "Duplicates"],
  /** The rest of a year's: its other months, and those for receipts set aside. */
  others: [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12].map((n) => monthFolderPath(PROGRAM, TARGET, 2026, n)),
    [...INBOX.slice(0, -1), "Personal cards"],
    [...INBOX.slice(0, -1), "Not business"],
  ],
  exports: bankStatementsPath(PROGRAM, TARGET, 2026, "Bank statements"),
  /** The real inbox, which the test copy never looks in. */
  otherTarget: receiptsInboxPath(PROGRAM, { ...TARGET, testFolder: null }, 2026),
};

/** Four of October's bank lines, as their receipts read. */
export const BAKERY = "Example Bakery\n05.10.2026 09:42\nRolls 14,00\nSumme 14,00 EUR\nKartenzahlung";
export const BOOKS = "Example Books\n06.10.2026\nSumme 20,00 EUR\nKartenzahlung";
export const GARAGE = "Example Garage\n07.10.2026\nSumme 30,00 EUR\nKartenzahlung";
/** No bank line has its vendor, its amount or its day. */
export const UNKNOWN_SHOP = "Example Florist\n12.11.2026\nSumme 47,11 EUR\nKartenzahlung";

export const READING: RawReading = {
  vendor: "Example Bakery",
  amount: "€14.00",
  date: "05.10.2026",
  kind: "receipt",
  paidBy: "card",
};

/** A PDF of empty pages, which `name` tells from another. */
export const smallPdf = (name: string, pages = 1): string => {
  const kids = Array.from({ length: pages }, (_, i) => i + 3);
  return [
    "%PDF-1.7",
    "1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj",
    `2 0 obj <</Type/Pages/Kids[${kids.map((n) => `${n} 0 R`).join(" ")}]/Count ${pages}>> endobj`,
    ...kids.map((n) => `${n} 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 200 300]>> endobj`),
    `trailer <</Root 1 0 R/Size ${pages + 3}>>`,
    "%%EOF",
    `% ${name}`,
  ].join("\n");
};

/** An open item about a receipt, as a run stores it. */
export function itemOn(kind: number, fileId: string, over: Partial<LineToWrite> = {}): LineToWrite {
  const key = { kind, subject: { type: "file" as const, fileId }, fingerprint: null };
  const month = { year: 2026, month: 10 };
  const found = { key, month, what: "Scan", where: "Receipts inbox", waitFrom: null, holds: null };
  return { ...newLine(found, "2026-11-10T08:00:00+01:00"), ...over };
}

export const itemIdFor = (kind: number, fileId: string): string =>
  itemIdOf(formatKey({ kind, subject: { type: "file", fileId }, fingerprint: null }));

const itemCells = (lines: readonly LineToWrite[]) =>
  [[...ITEM_COLUMNS], ...lines.map((l) => rowOf(lineTexts(l), ITEM_COLUMNS))].map((r) => r.map((t) => cell(t)));

/** The lines as the tab gives them back. */
export const storedItems = (lines: readonly LineToWrite[]): ItemLine[] => readLines(itemCells(lines));

export interface ReceiptsApp extends Built {
  reader: FakeMacText;
  /**
   * A PDF in a folder, whose text the Mac's reader finds and whose pages it draws, "Scan 1.pdf, page 1"; its file ID.
   */
  put(
    path: readonly string[],
    name: string,
    says?: string | MacTextResult,
    stored?: Partial<StoredScan>,
    over?: Partial<DriveFile>,
    pages?: number,
  ): string;
  /** Says that a file has this reading, made by `by`. */
  read(fileId: string, read: Partial<RawReading> | { unreadable: string }, by: string): void;
  /** Puts a file on October's bank line, by its place from 1. */
  file(line: number, fileId: string): void;
  /** The needs-attention list. Before the first request, or in the place of the one that is there. */
  items(lines: readonly LineToWrite[]): Promise<void>;
  /** The rule tabs and the Categories. Before the first request. */
  rules(rows: Rows): Promise<void>;
  /** An export of the bank's, as the import keeps it in Drive; its file ID. */
  keepExport(...bookings: CsvBooking[]): string;
  /** What a route says once it has filed this receipt on one of October's lines, by its key. */
  clicked(scan: string, key: string): void;
  /** The calls to Google since the last time, by service and name. */
  calls(): Record<string, number>;
  ok<T>(path: string): Promise<T>;
}

export type ReceiptsAppOver = Pick<ReceiptsOnThisMac, "waitMs"> & { opensMonths?: true };

/** The app on 14.11.2026. October has five bank lines. `waitMs`: how long a page waits for the Mac's reader. `more`: of the app. */
export async function receiptsApp(
  { opensMonths, ...onMac }: ReceiptsAppOver = {},
  more: Parameters<typeof buildApp>[0] = {},
): Promise<ReceiptsApp> {
  const on = demoFakes(new Date("2026-11-14T14:20:05.000Z"));
  const { fakes } = on;
  const { drive } = fakes;
  const line = (date: string, vendor: string, amount: string) => sheetRow({ date, vendor, amount });
  await fakes
    .sheet(FINANCE)
    .addMonth(OCTOBER, [
      line("05.10.2026", "Example Bakery", "€14.00"),
      line("06.10.2026", "Example Books", "€20.00"),
      line("07.10.2026", "Example Garage", "€30.00"),
      line("08.10.2026", "Example Trams", "€3.00"),
      line("20.10.2026", "Example Bakery", "€9.50"),
    ]);
  for (const path of [FOLDERS.inbox, FOLDERS.october, FOLDERS.duplicates]) drive.addPath(path);

  let counts: Record<string, number> = {};
  const counted = <T extends object>(service: string, of: T): T =>
    new Proxy(of, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        return (...args: unknown[]): unknown => {
          const call = `${service}.${String(key)}`;
          counts[call] = (counts[call] ?? 0) + 1;
          // As it is now: a test may have put another in its place since.
          return Reflect.apply(Reflect.get(target, key) as typeof value, target, args);
        };
      },
    });
  fakes.openDrive = async () => counted("drive", drive);
  fakes.openSheets = async ({ id }) => counted(id === FINANCE ? "finance" : "tool", fakes.sheet(id));

  const answers: Record<string, MacTextResult> = {};
  const pictures: Record<string, Uint8Array> = {};
  const reader = new FakeMacText(answers, pictures);
  const receiptsOnThisMac = { mac: reader, disk: memoryScanDisk(fakes.disk), ...onMac };
  const built = buildApp({ on, receiptsOnThisMac, ...(opensMonths ? { opensMonths } : {}), ...more });
  const fileOf = (id: string): DriveFile => drive.files.find((f) => f.id === id)!;
  return {
    ...built,
    reader,
    put(path, name, says = BAKERY, stored = {}, over = {}, pages = 1) {
      const file = drive.putFile(drive.addPath(path), name, Buffer.from(smallPdf(name, pages)));
      Object.assign(file, over);
      file.properties = changesTo({ ...NOTHING_STORED, ...stored }, {});
      const onMac = `/demo/downloads/receipts/${file.id}.pdf`;
      answers[onMac] = typeof says === "string" ? { ok: true, pages: [says] } : says;
      for (let n = 1; n <= pages; n++) pictures[`${onMac}#${n}`] = Buffer.from(`${name}, page ${n}`);
      return file.id;
    },
    read(fileId, read, by) {
      const file = fileOf(fileId);
      const is = "unreadable" in read ? read : { ...READING, ...read };
      const reading = { read: is, by, content: contentMark(file.md5Checksum!) };
      const held = file.properties ?? {};
      file.properties = { ...held, ...changesTo({ ...readStored(held).stored, reading }, held) };
    },
    file(at, fileId) {
      fakes.sheet(FINANCE).tab(OCTOBER).grid[at]![5] = filledCell(fileId);
    },
    async items(lines) {
      const tool = fakes.sheet(TOOL);
      if (tool.grids.has(ITEMS_TAB)) tool.tab(ITEMS_TAB).grid = itemCells(lines);
      else await tool.addTab(ITEMS_TAB, itemCells(lines));
    },
    async rules(rows) {
      const { tabs } = rulesNow(rows);
      const tool = fakes.sheet(TOOL);
      for (const tab of ["Vendors", "Credits", "Tags"] as const)
        await tool.addTab(
          tab,
          tabs[GRID[tab]].map((r) => [...r]),
        );
      await tool.addTab(CATEGORIES_TAB, tabCells(CATEGORIES_HEADERS, CATEGORIES));
    },
    keepExport(...bookings) {
      const text = new TextEncoder().encode(bankCsv(ACCOUNT, bookings));
      return drive.putFile(drive.addPath(FOLDERS.exports), "export.csv", text, "text/csv").id;
    },
    clicked(scan, key) {
      const stored = async () => ({
        lines: readLines(await fakes.sheet(TOOL).readCells(ITEMS_TAB)),
        missing: null,
        unread: false,
      });
      const program = built.ctx.settings.latest();
      const tool = { state: "seen" as const, tabs: fakes.sheet(TOOL).titles(), itemLabels: [] };
      built.ctx.receipts!.changed({ program, tool, stored }, { scan, line: { year: 2026, key } });
    },
    calls() {
      const now = counts;
      counts = {};
      return now;
    },
    async ok<T>(path: string) {
      const res = await get(built.app, path);
      if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`);
      return (await res.json()) as T;
    },
  };
}
