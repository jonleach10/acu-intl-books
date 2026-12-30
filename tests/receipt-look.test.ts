// A look at the program's receipts when two years are open: the folders and the finance sheet of each. On the fakes.
// Synthetic data only.

import { expect, it } from "vitest";
import { FakeMacText } from "../src/sandbox/fakes/mac-text";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { memoryScanDisk } from "../src/sandbox/fakes/scan-disk";
import { cell, sheetRow } from "../src/sandbox/fakes/sheets";
import { monthFolderPath, receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { parseDate } from "../src/shared/dates";
import { ReceiptLooker } from "../src/tools/receipts-inbox/receipt-look";
import { filledCell } from "./amazon-receipts-fakes";
import { DEMO_PROGRAM } from "./helpers/log-rows";

const TARGET = resolveDriveTarget(DEMO_PROGRAM, {});
const CONTEXT = { rules: [], personalCards: [], today: parseDate("14.01.2027"), oldestYear: null };

const sheetOf = (id: string) => ({ id, isProduction: false, label: "the test copy" });

async function twoYears(years: [number | null, number | null]) {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2027-01-14T10:00:00.000Z") });
  const line = (date: string, vendor: string, amount: string) => [sheetRow({ date, vendor, amount })];
  await fakes.sheet("old").addMonth("(12) December 2026", line("29.12.2026", "Example Books", "€20.00"));
  await fakes.sheet("new").addMonth("(1) January 2027", line("04.01.2027", "Example Bakery", "€14.00"));
  const inbox = (year: number) => fakes.drive.addPath(receiptsInboxPath(DEMO_PROGRAM, TARGET, year));
  const put = (year: number, name: string) =>
    fakes.drive.putFile(inbox(year), name, Buffer.from(`%PDF-1.7 ${name}`)).id;
  // Scanned into the old year's inbox, booked in the new year.
  const [late, own] = [put(2026, "Late.pdf"), put(2027, "Own.pdf")];
  const reader = new FakeMacText({
    [`/mac/${late}.pdf`]: { ok: true, pages: ["Example Bakery\n04.01.2027\nSumme 14,00 EUR\nKartenzahlung"] },
    [`/mac/${own}.pdf`]: { ok: true, pages: ["Example Books\n29.12.2026\nSumme 20,00 EUR\nKartenzahlung"] },
  });
  const looker = new ReceiptLooker(
    {
      drive: fakes.drive,
      financeSheets: [
        { year: years[0], target: sheetOf("old"), sheets: fakes.sheet("old") },
        { year: years[1], target: sheetOf("new"), sheets: fakes.sheet("new") },
      ],
      onMac: { mac: reader, disk: memoryScanDisk(fakes.disk) },
      now: () => fakes.now(),
    },
    { program: DEMO_PROGRAM, target: TARGET, localDir: "/mac" },
  );
  return { fakes, looker, late, own };
}

it("a file that lies in both years' inboxes is one receipt, and none once a line of either year has it", async () => {
  const { fakes, looker, late, own } = await twoYears([2026, 2027]);
  const [old, young] = [late, own].map((id) => fakes.drive.files.find((f) => f.id === id)!);
  young!.md5Checksum = old!.md5Checksum;
  young!.createdTime = "2027-01-02T10:00:00.000Z";
  old!.createdTime = "2027-01-03T10:00:00.000Z";
  const found = async () => {
    const look = await looker.look(Promise.resolve(CONTEXT), Promise.resolve(null));
    return [[...(await look.findLines()).keys()], (await look.receipt(late))!.isSameFile];
  };
  expect(await found()).toEqual([[own], true]);

  young!.folderId = fakes.drive.addPath(monthFolderPath(DEMO_PROGRAM, TARGET, 2027, 1));
  fakes.sheet("new").tab("(1) January 2027").grid[1]![5] = filledCell(own);
  expect(await found()).toEqual([[], true]);
});

it("a receipt still in one year's inbox that the other year's Cash tab has is no open receipt", async () => {
  const { fakes, looker, late, own } = await twoYears([2026, 2027]);
  await fakes.sheet("new").addTab("Cash");
  const { grid } = fakes.sheet("new").tab("Cash");
  grid.push(["04.01.2027", "Musterstadt Kiosk", "€22.22", "", "CASH PAYMENT", "€11.11"].map((text) => cell(text)));
  grid[0]!.push(filledCell(late));
  const look = await looker.look(Promise.resolve(CONTEXT), Promise.resolve(null));
  expect(await look.receipt(late)).toMatchObject({ isOnCash: true, isOpen: false, on: null, known: null });
  expect([...(await look.findLines()).keys()]).toEqual([own]);
});

it.each<[string, [number | null, number | null]]>([
  ["as the list of finance sheets says", [2026, 2027]],
  ["as each sheet's own month tabs say", [null, null]],
])("a receipt in one year's inbox can be on the other year's bank line, the years %s", async (_, years) => {
  const { looker, late, own } = await twoYears(years);
  const look = await looker.look(Promise.resolve(CONTEXT), Promise.resolve(null));
  expect(look.lines.map((l) => [l.vendor, look.sheetYear(l)])).toEqual([
    ["Example Books", 2026],
    ["Example Bakery", 2027],
  ]);
  const [first, second] = [await look.receipt(late), await look.receipt(own)];
  const best = (of: typeof first) => [of!.known!.answer, look.sheetYear(of!.known!.lines[0]!.line)];
  expect([best(first), best(second)]).toEqual([
    ["suggested", 2027],
    ["suggested", 2026],
  ]);
});
