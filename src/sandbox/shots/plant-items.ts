// The needs-attention items a scene starts from. No run stores one yet, so they are put on the Needs attention tab here:
// the demo's own loose receipts, as the inbox's planner words them, then one of each other sort, made up on the demo's
// bank lines.

import { formatDate, parseDate } from "../../shared/dates";
import { bankLineSubjects, findBankLine } from "../../shared/items/bank-lines";
import type { ItemKey, RowSubject } from "../../shared/items/key";
import {
  type FoundItem,
  ITEM_COLUMNS,
  ITEMS_TAB,
  lineTexts,
  newLine,
  rowOf,
  type StoredLine,
} from "../../shared/items/line";
import { NAMED_LINES, type NamedAs, namedIn, type NamedLines } from "../../shared/items/named-lines";
import { KINDS } from "../../shared/items/kinds";
import { ItemStore } from "../../shared/items/store";
import { moneyOf } from "../../shared/program-format";
import { localIso, newRunId } from "../../shared/run-lock/record";
import { findHeader } from "../../shared/sheet-cells";
import { VERSION } from "../../shared/version";
import { withLog } from "../../shared/write-path/run";
import { planReceiptItems } from "../../tools/receipts-inbox/items";
import { DEMO_ADMIN_EMAIL } from "../demo-data/sharing";
import { cell, type FakeSheets } from "../fakes/sheets";
import type { FinishedDemo } from "../run";

const OCTOBER = "(10) October 2026";
const IN_OCTOBER = { year: 2026, month: 10 };
const GONE_LINE = "Mustermarkt, 22.10.2026, €31.51";

export function plantItems({ filed, ports, program, toolSpreadsheetId }: FinishedDemo, finance: FakeSheets): void {
  const now = ports.now();
  const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  const scanned = parseDate("30.10.2026");
  const { raise } = planReceiptItems({
    result: filed,
    unread: [],
    arrived: new Map(filed.inbox.map((fileId) => [fileId, scanned])),
    open: [],
    today,
    formats: program,
  });
  const receipts = raise.map(({ kind, fileId, month, what, waitFrom, lines, linesAs }) =>
    receipt(kind, fileId, { month, what, waitFrom, lines, linesAs }),
  );

  const october = bankLineSubjects(OCTOBER, finance.tab(OCTOBER).grid, moneyOf(program)).flatMap(
    (l) => l.subject ?? [],
  );
  const lineOf = (date: string, cents: number): RowSubject => {
    const found = october.find((s) => formatDate(s.date) === date && s.cents === cents);
    if (found === undefined) throw new Error(`The demo's October has no bank line of ${date}`);
    return found;
  };
  const madeUp: FoundItem[] = [
    // On a finished line, so the line is open again.
    found(
      { kind: 9, subject: lineOf("14.10.2026", 3890), fingerprint: "abcdefg" },
      { what: "Beispielbahn, 14.10.2026" },
    ),
    // A second one on the same line.
    found(
      { kind: 11, subject: lineOf("14.10.2026", 3890), fingerprint: "defghij" },
      { what: "Beispielbahn, 14.10.2026" },
    ),
    // A copy of a receipt that is filed.
    receipt(2, "demo-copy", {
      month: IN_OCTOBER,
      what: "Beispiel Bäckerei, 24.10.2026, €8.79",
      waitFrom: parseDate("24.10.2026"),
      lines: [lineOf("24.10.2026", 879)],
      linesAs: "copy",
    }),
    // Its bank line isn't on the sheet.
    found(
      { kind: 9, subject: { ...lineOf("22.10.2026", 3115), cents: 3151 }, fingerprint: "bcdefgh" },
      { what: GONE_LINE },
    ),
    found(
      {
        kind: 12,
        subject: { type: "permission", fileId: "demo-month-folder", permissionId: "anyoneWithLink" },
        fingerprint: "cdefghi",
      },
      { month: null, what: "October Receipts, open to anyone with the link", where: "Demo drive" },
    ),
  ];

  // A bank line with no receipt has a line on the tab once the admin labels it.
  const missing = found({ kind: 1, subject: lineOf("15.10.2026", 8400), fingerprint: null }, {});
  const added = localIso(now, 0);
  const lines = [
    ...[...receipts, ...madeUp].map((item) => newLine(item, added)),
    { ...newLine(missing, added), label: "Waiting for the Vendor" },
  ];
  const { grid } = ports.sheet(toolSpreadsheetId).tab(ITEMS_TAB);
  for (const line of lines) grid.push(rowOf(lineTexts(line), ITEM_COLUMNS).map((text) => cell(text)));
}

/**
 * Closes two of them, through the write path so that the log has each: a run files the receipt that names one bank line on
 * that line, and its item with it as one change; and the admin dismisses the one whose bank line isn't on the sheet.
 */
export async function closeItems(
  { ports, program, toolSpreadsheetId }: FinishedDemo,
  finance: FakeSheets,
  financeId: string,
) {
  const toolSpreadsheet = { id: toolSpreadsheetId, isProduction: false, label: "the demo tool spreadsheet" };
  const now = ports.now();
  const at = localIso(now, 0);
  const person = `The admin (${DEMO_ADMIN_EMAIL})`;
  const by = (hex: string, why: string, holdsLock: boolean) => {
    const run = newRunId(now, -now.getTimezoneOffset(), hex);
    return {
      run,
      ports: withLog(ports, { run, person, via: "app", version: VERSION, why, holdsLock, toolSpreadsheet }),
    };
  };
  const stored = async (store: ItemStore) => (await store.read()).flatMap((line) => (line.known ? [line] : []));

  const filing = by("5a1e05", "File receipts", true);
  await filing.ports.start();
  const store = await ItemStore.open(filing.ports, toolSpreadsheet);
  const receipt = (await stored(store)).find((l) => isLooseInOctober(l) && namedOn(l).length === 1)!;
  const { grid, sheetId } = finance.tab(OCTOBER);
  const row = findBankLine(namedOn(receipt)[0]!, OCTOBER, grid, moneyOf(program))! - 1;
  const texts = grid.map((r) => r.map((c) => c.text));
  const col = findHeader(texts, ["Receipt"]).columns.Receipt!;
  await filing.ports.under("filing", "Filed: exact amount, one open row", async (changeId) => {
    const sheets = await filing.ports.openSheets({ id: financeId, isProduction: false, label: "the demo test copy" });
    await sheets.writeCells(sheetId, [{ row, col, value: { kind: "fileChip", uri: chipOf(receipt) } }]);
    await store.act([receipt], { do: "close", how: "Filed in a run", at, by: { run: filing.run }, change: changeId() });
  });
  await filing.ports.finish("Filed 1");

  const click = by("5a1e06", "The admin dismissed an item", false);
  const clicked = await ItemStore.open(click.ports, toolSpreadsheet);
  const proposal = (await stored(clicked)).find((l) => l.what === GONE_LINE)!;
  await click.ports.under("item", "The admin dismissed an item", async (changeId) => {
    const because = "The bank line was entered twice, and one was taken out";
    await clicked.act([proposal], { do: "dismiss", because, at, by: { person }, change: changeId() });
  });
}

function isLooseInOctober({ key, month }: StoredLine): boolean {
  return key.subject.type === "file" && month?.month === IN_OCTOBER.month;
}

function namedOn({ holds }: StoredLine): RowSubject[] {
  const named = namedIn(holds);
  return named?.as === "choice" ? named.lines : [];
}

function chipOf({ key: { subject } }: StoredLine): string {
  return `https://drive.google.com/file/d/${subject.type === "file" ? subject.fileId : ""}/view`;
}

/** Labels every open item that has none, as the admin would on another Mac. */
export function labelAll(tool: FakeSheets): void {
  const { grid } = tool.tab(ITEMS_TAB);
  const [label, resolved] = [ITEM_COLUMNS.indexOf("Label"), ITEM_COLUMNS.indexOf("Resolved")];
  for (const row of grid.slice(1)) if (!row[label]?.text && !row[resolved]?.text) row[label] = cell("Ask Someone");
}

function found(key: ItemKey, over: Partial<FoundItem>): FoundItem {
  return { key, month: IN_OCTOBER, what: "", where: OCTOBER, waitFrom: null, holds: null, ...over };
}

/** A loose receipt, with the bank lines it names when its kind stores them. */
function receipt(
  kind: number,
  fileId: string,
  {
    lines,
    linesAs,
    ...words
  }: Pick<FoundItem, "month" | "what" | "waitFrom"> & { lines: readonly RowSubject[]; linesAs: NamedAs },
): FoundItem {
  const named: NamedLines = {
    as: linesAs,
    lines: lines.map(({ tab, date, cents, place }) => ({ tab, date: formatDate(date), cents, place })),
  };
  return found(
    { kind, subject: { type: "file", fileId }, fingerprint: null },
    { ...words, where: "Receipts inbox", holds: KINDS.get(kind)!.holds === NAMED_LINES ? named : null },
  );
}
