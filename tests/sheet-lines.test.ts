// The bank lines a receipt is looked for among: what of a finance sheet and its import record each has. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell, FakeSheets, headerRow, MONTH_HEADERS } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import type { CellInfo } from "../src/shared/sheet-cells";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { readSheetLines, type SheetLine } from "../src/tools/receipts-inbox/sheet-lines";
import { filledCell } from "./amazon-receipts-fakes";
import { DEMO_PROGRAM } from "./helpers/log-rows";

const OCTOBER = "(10) October 2026";

const row = (date: string, vendor: string, amount: string, over: { details?: string; reference?: string } = {}) => [
  cell(date),
  cell(vendor),
  cell(amount),
  cell(""),
  cell(over.details ?? ""),
  cell(""),
  cell(over.reference ?? ""),
];

/** A line of the import record, booked on `date`. */
const imported = (date: string, amount: number, vendor: string, purchased: string) =>
  ["print", date, "", vendor, OCTOBER, "2026-11-01T09:00:00.000Z", "export.csv", purchased].map((text, i) =>
    i === 2 ? cell(`€${-amount}`, amount) : cell(text),
  );

async function sheet(rows: CellInfo[][], record?: CellInfo[][]): Promise<FakeSheets> {
  const sheets = new FakeSheets();
  await sheets.addMonth(OCTOBER, rows);
  if (record) await sheets.addTab(LEDGER_TAB, [headerRow([...LEDGER_HEADER]), ...record]);
  return sheets;
}

const linesOf = (sheets: FakeSheets): Promise<SheetLine[]> => readSheetLines(sheets, DEMO_PROGRAM);

describe("a finance sheet's bank lines", () => {
  it("has what the sheet and the import record say of a line, named by its date, amount and place", async () => {
    const sheets = await sheet(
      [
        row("06.10.2026", "Example Bakery", "€13.40", { details: "Rolls", reference: "RE-70001" }),
        row("06.10.2026", "Example Bakery", "€13.40"),
        row("08.10.2026", "Example Trams", "€3.00"),
      ],
      [imported("08.10.2026", -3, "Example Trams", "07.10.2026 08:15:30")],
    );
    const lines = await linesOf(sheets);
    const booked = parseDate("06.10.2026");
    expect(lines[0]).toEqual({
      subject: { type: "row", tab: OCTOBER, date: booked, cents: 1340, place: 1 },
      vendor: "Example Bakery",
      booked,
      amountCents: 1340,
      foreignCents: null,
      bought: null,
      counterparty: "Example Bakery",
      texts: ["Rolls", "RE-70001"],
      filled: false,
      receipt: null,
    });
    expect(lines.map((l) => l.subject.place)).toEqual([1, 2, 1]);
    expect(lines[2]!.bought).toEqual({ date: parseDate("07.10.2026"), time: "08:15:30" });
  });

  it("has the lines with a receipt too, and marks Amazon and money in as a person's to name", async () => {
    const filled = row("06.10.2026", "Example Bakery", "€13.40");
    filled[5] = filledCell("filed-1");
    const sheets = await sheet([
      filled,
      row("07.10.2026", "Amazon", "€20.00"),
      [cell("08.10.2026"), cell("Example Tax Office"), cell("+€30.00", 30), ...["", "", "", ""].map((t) => cell(t))],
    ]);
    expect((await linesOf(sheets)).map((l) => [l.vendor, l.filled, l.receipt, l.targetOnly])).toEqual([
      ["Example Bakery", true, "filed-1", undefined],
      ["Amazon", false, null, "amazon"],
      ["Example Tax Office", false, null, "money-in"],
    ]);
  });

  it("marks money in that shows no plus, by the import record or else by its Category", async () => {
    const withCategory = row("09.10.2026", "Example Books", "€8.00");
    withCategory[3] = cell("Refund");
    const sheets = await sheet(
      [row("08.10.2026", "Example Shop", "€30.00"), withCategory, row("10.10.2026", "Example Shop", "€30.00")],
      [imported("08.10.2026", 30, "Example Shop", ""), imported("10.10.2026", -30, "Example Shop", "")],
    );
    expect((await linesOf(sheets)).map((l) => l.moneyIn)).toEqual([true, true, undefined]);
  });

  it("marks Amazon's money in too, by its plus", async () => {
    const refund = row("08.10.2026", "Amazon", "");
    refund[2] = cell("+€30.00", 30);
    const lines = await linesOf(await sheet([refund, row("09.10.2026", "Amazon", "€20.00")]));
    expect(lines.map((l) => [l.targetOnly, l.moneyIn])).toEqual([
      ["amazon", true],
      ["amazon", undefined],
    ]);
  });

  it("goes by the Category for a payment and its refund of one day, which the import record can't tell apart", async () => {
    const [paid, back] = [row("08.10.2026", "Example Shop", "€30.00"), row("08.10.2026", "Example Shop", "€30.00")];
    back[3] = cell("Refund");
    const sheets = await sheet(
      [paid, back],
      [imported("08.10.2026", -30, "Example Shop", ""), imported("08.10.2026", 30, "Example Shop", "")],
    );
    expect((await linesOf(sheets)).map((l) => l.moneyIn)).toEqual([undefined, true]);
  });

  it("reads a foreign amount from Details, and takes no exchange rate for a reference number", async () => {
    const details = "30.00 USD @ 1.2000, incl. €0.40 fee";
    const [line] = await linesOf(await sheet([row("06.10.2026", "Example Books", "€25.40", { details })]));
    expect([line!.foreignCents, line!.texts]).toEqual([3000, ["", ""]]);
  });

  it("leaves out a line whose date or amount nobody can read, and one of nothing", async () => {
    const sheets = await sheet([
      row("6 Oct", "Example Bakery", "€13.40"),
      row("06.10.2026", "Example Books", "fourteen"),
      row("06.10.2026", "Example Trams", "€0.00"),
      row("06.10.2026", "Example Garage", "€5.00"),
    ]);
    expect((await linesOf(sheets)).map((l) => l.vendor)).toEqual(["Example Garage"]);
  });

  it("takes a tab with no Reference column, and a record nobody can read", async () => {
    const sheets = new FakeSheets();
    const [first, ...others] = [headerRow(MONTH_HEADERS.slice(0, 6)), row("06.10.2026", "Example Bakery", "€13.40")];
    await sheets.addTab(OCTOBER, [first!, ...others.map((r) => r.slice(0, 6))]);
    await sheets.addTab(LEDGER_TAB, [[cell("Somebody cleared this")]]);
    expect(await linesOf(sheets)).toMatchObject([{ vendor: "Example Bakery", bought: null, texts: ["", ""] }]);
  });

  it("asks Google twice for a sheet, however many months it has", async () => {
    const sheets = await sheet([row("06.10.2026", "Example Bakery", "€13.40")], []);
    await sheets.addMonth("(11) November 2026", [row("02.11.2026", "Example Bakery", "€9.00")]);
    const asked: string[] = [];
    const lines = await readSheetLines(
      {
        listTabs: () => (asked.push("listTabs"), sheets.listTabs()),
        readTabs: (titles) => (asked.push("readTabs"), sheets.readTabs(titles)),
      },
      DEMO_PROGRAM,
    );
    expect(asked).toEqual(["listTabs", "readTabs"]);
    expect(lines).toHaveLength(2);
  });
});
