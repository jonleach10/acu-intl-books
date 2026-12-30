import { describe, expect, it } from "vitest";
import { parseReceiptName } from "../src/tools/duplicate-scan/names";
import { type DuplicateScanPorts, runDuplicateScan } from "../src/tools/duplicate-scan/run";
import { type ScanFolder, cashSummary, fileIdOf, scanDuplicates } from "../src/tools/duplicate-scan/scan";
import { type CellInfo, EMPTY_CELL } from "../src/shared/google/sheets";

const cell = (text: string): CellInfo => ({ text, links: [], chipUris: [], numberValue: null });
const chip = (uri: string): CellInfo => ({ text: "", links: [], chipUris: [uri], numberValue: null });
const link = (url: string, label: string): CellInfo => ({ text: label, links: [url], chipUris: [], numberValue: null });

const HEADER = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"].map((t) => cell(t));
const row = (date: string, vendor: string, amount: string, receipt: CellInfo = EMPTY_CELL): CellInfo[] => [cell(date), cell(vendor), cell(amount), EMPTY_CELL, EMPTY_CELL, receipt];
const tab = (title: string, rows: CellInfo[][]) => ({ title, cells: [HEADER, ...rows] });

const view = (id: string) => `https://drive.google.com/file/d/${id}/view`;
const sdk = (id: string) => `https://drive.google.com/file/d/${id}/view?usp=drivesdk`;

const folder = (month: number, files: ScanFolder["files"]): ScanFolder => ({ path: `2026/(${month}) Month 2026`, year: 2026, month, files });

describe("fileIdOf", () => {
  it("reads both URL forms", () => {
    expect(fileIdOf(view("abc_123-X"))).toBe("abc_123-X");
    expect(fileIdOf(sdk("abc_123-X"))).toBe("abc_123-X");
    expect(fileIdOf("https://drive.google.com/open?id=abc123")).toBe("abc123");
    expect(fileIdOf("https://example.com/")).toBeNull();
  });
});

describe("scanDuplicates", () => {
  it("finds a cross-month MD5 duplicate and says which copy a chip points to", () => {
    const folders = [
      folder(6, [{ id: "f1", name: "Brotmuster_€33.60_11.06.2026.pdf", md5Checksum: "aaa" }]),
      folder(7, [{ id: "f2", name: "Brotmuster_€33.60_11.06.2026(2).pdf", md5Checksum: "aaa" }]),
    ];
    const tabs = [tab("(6) June 2026", [row("11.06.2026", "Brotmuster", "-€33.60", chip(view("f1")))])];
    const r = scanDuplicates(folders, tabs);
    expect(r.sameContent).toHaveLength(1);
    const copies = r.sameContent[0]!.copies;
    expect(copies.map((c) => c.id)).toEqual(["f1", "f2"]);
    expect(copies[0]!.linkedRows).toEqual([{ tab: "(6) June 2026", row: 2 }]);
    expect(copies[1]!.linkedRows).toEqual([]);
    expect(r.sameStem).toEqual([]);
  });

  it("finds a same-content pair inside one folder", () => {
    const r = scanDuplicates([folder(6, [{ id: "a", name: "X_€7.00_09.06.2026.pdf", md5Checksum: "m" }, { id: "b", name: "Y_€8.00_09.06.2026.pdf", md5Checksum: "m" }])], []);
    expect(r.sameContent[0]!.copies.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("finds a same-stem pair whose content differs, once the (n) suffix is removed", () => {
    const folders = [
      folder(6, [{ id: "a", name: "Amazon_€61.35_23.06.2026.pdf", md5Checksum: "m1" }]),
      folder(6, [{ id: "b", name: "Amazon_€61.35_23.06.2026(2).pdf", md5Checksum: "m2" }, { id: "c", name: "Amazon_€11.40_23.06.2026.pdf", md5Checksum: "m3" }]),
    ];
    const r = scanDuplicates(folders, []);
    expect(r.sameContent).toEqual([]);
    expect(r.sameStem).toHaveLength(1);
    expect(r.sameStem[0]!.stem).toBe("Amazon_€61.35_23.06.2026.pdf");
    expect(r.sameStem[0]!.copies.map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("does not list a same-stem group when the content is the same (that is the first section)", () => {
    const folders = [folder(6, [{ id: "a", name: "A_€1.00_01.06.2026.pdf", md5Checksum: "m" }, { id: "b", name: "A_€1.00_01.06.2026(2).pdf", md5Checksum: "m" }])];
    expect(scanDuplicates(folders, []).sameStem).toEqual([]);
  });

  it("lists an unlinked file with a guessed row, and one with no guess", () => {
    const folders = [
      folder(6, [
        { id: "u1", name: "Brotmuster_€33.60_11.06.2026.pdf", md5Checksum: "m1" },
        { id: "u2", name: "Nobody_€1.23_05.06.2026.pdf", md5Checksum: "m2" },
        { id: "ok", name: "Shop_€10.00_06.06.2026.pdf", md5Checksum: "m3" },
      ]),
    ];
    const tabs = [
      tab("(6) June 2026", [
        row("11.06.2026", "Brotmuster", "-€33.60"),
        row("06.06.2026", "Shop", "-€10.00", chip(view("ok"))),
        row("11.06.2026", "Other", "-€33.60", chip(view("elsewhere"))),
      ]),
    ];
    const r = scanDuplicates(folders, tabs);
    expect(r.unlinked.map((u) => u.id)).toEqual(["u1", "u2"]);
    expect(r.unlinked[0]!.guesses.map((g) => ({ tab: g.tab, row: g.row }))).toEqual([
      { tab: "(6) June 2026", row: 2 },
      { tab: "(6) June 2026", row: 4 },
    ]);
    expect(r.unlinked[1]!.guesses).toEqual([]);
    expect(r.unlinked[0]!.folder).toBe("2026/(6) Month 2026");
  });

  it("guesses a row that already holds another receipt, and names that file", () => {
    const folders = [folder(6, [{ id: "u1", name: "Brotmuster_€33.60_11.06.2026.pdf" }, { id: "k", name: "Kept_€33.60_11.06.2026.pdf" }])];
    const tabs = [tab("(6) June 2026", [row("11.06.2026", "Brotmuster", "-€33.60", chip(view("k"))), row("11.06.2026", "Gone", "-€33.60", chip(view("outside")))])];
    const u1 = scanDuplicates(folders, tabs).unlinked[0]!;
    expect(u1.guesses).toEqual([
      { tab: "(6) June 2026", row: 2, receipt: "other", otherFile: "Kept_€33.60_11.06.2026.pdf" },
      { tab: "(6) June 2026", row: 3, receipt: "other", otherFile: null },
    ]);
    expect(u1.category).toBe("spare");
  });

  it("marks a file whose guessed row has an empty Receipt as a likely missing chip", () => {
    const folders = [folder(6, [{ id: "u1", name: "Brotmuster_€33.60_11.06.2026.pdf" }])];
    const tabs = [tab("(6) June 2026", [row("11.06.2026", "Brotmuster", "-€33.60")])];
    const u1 = scanDuplicates(folders, tabs).unlinked[0]!;
    expect(u1.guesses).toEqual([{ tab: "(6) June 2026", row: 2, receipt: "empty", otherFile: null }]);
    expect(u1.category).toBe("missing-chip");
  });

  it("marks a file with no matching row as no row found", () => {
    const u = scanDuplicates([folder(6, [{ id: "u1", name: "Nobody_€1.23_05.06.2026.pdf" }])], []).unlinked[0]!;
    expect(u.category).toBe("no-row");
  });

  it("guesses from an old-style name", () => {
    const folders = [folder(6, [{ id: "u1", name: "Grillmuster_ €333.33_05.06.2026.pdf ((" }])];
    const tabs = [tab("(6) June 2026", [row("05.06.2026", "Grillmuster", "-€333.33")])];
    expect(scanDuplicates(folders, tabs).unlinked[0]!.category).toBe("missing-chip");
  });

  it("marks the parts of a combined PDF whose combined file is linked", () => {
    const folders = [
      folder(9, [
        { id: "p1", name: "Herbergsmuster Hotels_€1,607.40_22.09.2026(1).pdf" },
        { id: "p2", name: "Herbergsmuster Hotels_€1,607.40_22.09.2026(2).pdf" },
        { id: "m", name: "Herbergsmuster Hotels_€1,607.40_22.09.2026.pdf" },
        { id: "q", name: "Lonely_€5.00_22.09.2026(1).pdf" },
      ]),
    ];
    const tabs = [tab("(9) September 2026", [row("22.09.2026", "Herbergsmuster", "-€1,607.40", chip(view("m")))])];
    const manifest = {
      entries: [
        { fileId: "p1", driveName: "Herbergsmuster Hotels_€1,607.40_22.09.2026(1).pdf", md5: "x", localPath: "a", status: "filed" as const, read: null, filed: { tab: "(9) September 2026", row: 2, name: "Herbergsmuster Hotels_€1,607.40_22.09.2026(1).pdf", merged: { fileId: "m", name: "Herbergsmuster Hotels_€1,607.40_22.09.2026.pdf" } } },
        { fileId: "p2", driveName: "Herbergsmuster Hotels_€1,607.40_22.09.2026(2).pdf", md5: "y", localPath: "b", status: "filed" as const, read: null, filed: { tab: "(9) September 2026", row: 2, name: "Herbergsmuster Hotels_€1,607.40_22.09.2026(2).pdf", merged: { fileId: "m", name: "Herbergsmuster Hotels_€1,607.40_22.09.2026.pdf" } } },
      ],
    };
    const r = scanDuplicates(folders, tabs, manifest);
    expect(r.unlinked.map((u) => [u.id, u.category])).toEqual([
      ["p1", "combined-part"],
      ["p2", "combined-part"],
      ["q", "no-row"],
    ]);
    expect(r.unlinked[0]!.combinedInto).toBe("Herbergsmuster Hotels_€1,607.40_22.09.2026.pdf");
    // Without a manifest the parts fall back to the amount-and-date guess.
    expect(scanDuplicates(folders, tabs).unlinked[0]!.category).toBe("spare");
  });

  it("counts a link or a chip in any tab, including the Cash tab, as linking the file", () => {
    const folders = [folder(6, [{ id: "c1", name: "Bakery_€3.00_01.06.2026.pdf" }, { id: "c2", name: "Cafe_€4.00_01.06.2026.pdf" }])];
    const cash = { title: "Cash", cells: [[cell("01.06.2026"), cell("Bakery"), cell("€3.00"), EMPTY_CELL, EMPTY_CELL, EMPTY_CELL, chip(sdk("c1"))]] };
    const june = tab("(6) June 2026", [row("01.06.2026", "Cafe", "-€4.00", link(view("c2"), "Cafe_€4.00_01.06.2026.pdf"))]);
    expect(scanDuplicates(folders, [cash, june]).unlinked).toEqual([]);
  });

  it("lists a file linked from two rows, once, with both rows", () => {
    const folders = [folder(6, [{ id: "s", name: "Amazon_€23.70_08.06.2026.pdf", md5Checksum: "m" }])];
    const tabs = [
      tab("(6) June 2026", [row("08.06.2026", "Amazon", "-€14.90", chip(view("s"))), row("09.06.2026", "Amazon", "-€8.80", chip(sdk("s"))), row("10.06.2026", "Other", "-€1.00", chip(view("t")))]),
    ];
    const r = scanDuplicates(folders, tabs);
    expect(r.linkedTwice).toEqual([
      {
        id: "s",
        name: "Amazon_€23.70_08.06.2026.pdf",
        rows: [
          { tab: "(6) June 2026", row: 2 },
          { tab: "(6) June 2026", row: 3 },
        ],
      },
    ]);
  });

  it("does not count one row with a chip and a link to the same file as linked twice", () => {
    const both: CellInfo = { text: "", links: [view("s")], chipUris: [sdk("s")], numberValue: null };
    const tabs = [tab("(6) June 2026", [row("01.06.2026", "A", "-€1.00", both)])];
    expect(scanDuplicates([], tabs).linkedTwice).toEqual([]);
  });

  it("skips a tab with no header instead of failing", () => {
    const r = scanDuplicates([folder(6, [{ id: "u", name: "A_€1.00_01.06.2026.pdf" }])], [{ title: "(6) June 2026", cells: [[cell("junk")]] }]);
    expect(r.unlinked[0]!.guesses).toEqual([]);
    expect(r.skippedTabs).toHaveLength(1);
  });
});

/** A Cash tab row: A Date, B Vendor, C Amount, D Category, E Details, F balance, G receipt. */
const cashRow = (date: string, vendor: string, amount: string, details: string, receipt: CellInfo = EMPTY_CELL): CellInfo[] => [
  cell(date),
  cell(vendor),
  cell(amount),
  EMPTY_CELL,
  cell(details),
  EMPTY_CELL,
  receipt,
];
const cashTab = (rows: CellInfo[][]) => ({ title: "Cash", cells: rows });

describe("scanDuplicates: bank date window", () => {
  it("matches a card receipt to a row booked 2 days later and shows the gap", () => {
    const folders = [folder(6, [{ id: "u", name: "Shop_€10.00_04.06.2026.pdf" }])];
    const u = scanDuplicates(folders, [tab("(6) June 2026", [row("06.06.2026", "Shop", "-€10.00")])]).unlinked[0]!;
    expect(u.category).toBe("missing-chip");
    expect(u.guesses).toEqual([{ tab: "(6) June 2026", row: 2, receipt: "empty", otherFile: null, dayGap: 2 }]);
  });

  it("matches 5 days later but not 6", () => {
    const folders = [folder(6, [{ id: "u", name: "Shop_€10.00_04.06.2026.pdf" }])];
    expect(scanDuplicates(folders, [tab("(6) June 2026", [row("09.06.2026", "Shop", "-€10.00")])]).unlinked[0]!.guesses[0]?.dayGap).toBe(5);
    const six = scanDuplicates(folders, [tab("(6) June 2026", [row("10.06.2026", "Shop", "-€10.00")])]).unlinked[0]!;
    expect(six.guesses).toEqual([]);
    expect(six.category).toBe("no-row");
  });

  it("does not match a row booked before the receipt date", () => {
    const folders = [folder(6, [{ id: "u", name: "Shop_€10.00_04.06.2026.pdf" }])];
    expect(scanDuplicates(folders, [tab("(6) June 2026", [row("03.06.2026", "Shop", "-€10.00")])]).unlinked[0]!.guesses).toEqual([]);
  });

  it("prefers the exact-date row and leaves dayGap off it", () => {
    const folders = [folder(6, [{ id: "u", name: "Shop_€10.00_04.06.2026.pdf" }])];
    const tabs = [tab("(6) June 2026", [row("06.06.2026", "Shop", "-€10.00"), row("04.06.2026", "Shop", "-€10.00")])];
    const guesses = scanDuplicates(folders, tabs).unlinked[0]!.guesses;
    expect(guesses).toEqual([{ tab: "(6) June 2026", row: 3, receipt: "empty", otherFile: null }]);
    expect(guesses[0]).not.toHaveProperty("dayGap");
  });

  it("calls a later row that holds another receipt a spare, with the gap", () => {
    const folders = [folder(6, [{ id: "u", name: "Shop_€10.00_04.06.2026.pdf" }, { id: "k", name: "Kept_€10.00_06.06.2026.pdf" }])];
    const tabs = [tab("(6) June 2026", [row("07.06.2026", "Shop", "-€10.00", chip(view("k")))])];
    const u = scanDuplicates(folders, tabs).unlinked[0]!;
    expect(u.category).toBe("spare");
    expect(u.guesses[0]).toMatchObject({ receipt: "other", dayGap: 3 });
  });

  it("lists every row in the window when no row has the exact date", () => {
    const folders = [folder(6, [{ id: "u", name: "Shop_€10.00_04.06.2026.pdf" }])];
    const tabs = [tab("(6) June 2026", [row("05.06.2026", "Shop", "-€10.00", chip(view("x"))), row("08.06.2026", "Shop", "-€10.00")])];
    const u = scanDuplicates(folders, tabs).unlinked[0]!;
    expect(u.guesses.map((g) => [g.row, g.dayGap])).toEqual([[2, 1], [3, 4]]);
    expect(u.category).toBe("missing-chip");
  });
});

describe("scanDuplicates: possibly paid in cash", () => {
  const cashFile = (id: string, name: string) => folder(5, [{ id, name }]);

  it("matches a file with no row to a Cash tab payment of the same amount within 3 days", () => {
    const tabs = [tab("(5) May 2026", []), cashTab([cashRow("20.05.2026", "Casa Muster", "€91.30", "CASH PAYMENT flowers")])];
    const u = scanDuplicates([cashFile("c", "CasaMuster_€91.30_19.05.2026.pdf")], tabs).unlinked[0]!;
    expect(u.category).toBe("no-row");
    expect(u.cash).toEqual({ amountCents: 9130, date: "19.05.2026", match: { row: 1, date: "20.05.2026", dayGap: 1, receipt: "empty", otherFile: null } });
  });

  it("names the other file when the Cash tab payment links one", () => {
    const tabs = [cashTab([cashRow("19.05.2026", "Casa Muster", "€91.30", "CASH PAYMENT", chip(view("other")))])];
    const folders = [folder(5, [{ id: "c", name: "CasaMuster_€91.30_19.05.2026.pdf" }, { id: "other", name: "Receipt_€91.30_19.05.2026.pdf" }])];
    const u = scanDuplicates(folders, tabs).unlinked[0]!;
    expect(u.cash?.match).toMatchObject({ row: 1, dayGap: 0, receipt: "other", otherFile: "Receipt_€91.30_19.05.2026.pdf" });
  });

  it("does not match a payment 4 days away, a different amount, or a withdrawal", () => {
    const tabs = [
      cashTab([
        cashRow("23.05.2026", "Casa Muster", "€91.30", "CASH PAYMENT"),
        cashRow("19.05.2026", "Casa Muster", "€92.30", "CASH PAYMENT"),
        [cell("19.05.2026"), cell("Bank"), cell("€91.30"), cell("CASH WITHDRAW"), EMPTY_CELL, EMPTY_CELL, EMPTY_CELL],
      ]),
    ];
    const u = scanDuplicates([cashFile("c", "CasaMuster_€91.30_19.05.2026.pdf")], tabs).unlinked[0]!;
    expect(u.cash).toEqual({ amountCents: 9130, date: "19.05.2026", match: null });
  });

  it("takes the closest payment date", () => {
    const tabs = [cashTab([cashRow("21.05.2026", "A", "€91.30", "CASH PAYMENT"), cashRow("19.05.2026", "A", "€91.30", "CASH PAYMENT")])];
    expect(scanDuplicates([cashFile("c", "CasaMuster_€91.30_19.05.2026.pdf")], tabs).unlinked[0]!.cash?.match?.row).toBe(2);
  });

  it("gives a file with no bank row and no cash match a cash candidate with no match, and no note", () => {
    const u = scanDuplicates([cashFile("c", "CasaMuster_€91.30_19.05.2026.pdf")], []).unlinked[0]!;
    expect(u.cash).toEqual({ amountCents: 9130, date: "19.05.2026", match: null });
    expect(u.note).toBeUndefined();
  });

  it("keeps a file with no amount in the name as no row found, with a note", () => {
    const u = scanDuplicates([cashFile("c", "scan0001.pdf")], []).unlinked[0]!;
    expect(u.category).toBe("no-row");
    expect(u.cash).toBeUndefined();
    expect(u.note).toMatch(/no amount and date/i);
  });

  it("keeps a file whose amount and date match a row in another month's tab, with a note", () => {
    const tabs = [tab("(5) May 2026", []), tab("(6) June 2026", [row("02.06.2026", "Shop", "-€10.00")])];
    const u = scanDuplicates([cashFile("c", "Shop_€10.00_31.05.2026.pdf")], tabs).unlinked[0]!;
    expect(u.category).toBe("no-row");
    expect(u.cash).toBeUndefined();
    expect(u.note).toContain("(6) June 2026 row 2");
  });

  it("leaves parts of a combined PDF and files with a guessed row out of the cash group", () => {
    const tabs = [tab("(5) May 2026", [row("09.05.2026", "Shop", "-€10.00")])];
    const u = scanDuplicates([cashFile("c", "Shop_€10.00_09.05.2026.pdf")], tabs).unlinked[0]!;
    expect(u.category).toBe("missing-chip");
    expect(u.cash).toBeUndefined();
  });
});

describe("cashSummary", () => {
  it("totals the cash candidates, counting copies of one name once, and splits on and off the Cash tab", () => {
    const folders = [
      folder(5, [
        { id: "a", name: "CasaMuster_€91.30_19.05.2026.pdf" },
        { id: "b", name: "CasaMuster_€91.30_19.05.2026(2).pdf" },
        { id: "c", name: "CasaMuster_€47.60_26.05.2026.pdf" },
        { id: "d", name: "CasaMuster_€64.90_07.05.2026.pdf" },
      ]),
    ];
    const tabs = [cashTab([cashRow("26.05.2026", "Casa Muster", "€47.60", "CASH PAYMENT")])];
    const s = cashSummary(scanDuplicates(folders, tabs).unlinked);
    expect(s.onTab.map((u) => u.id)).toEqual(["c"]);
    expect(s.notOnTab.map((u) => u.id)).toEqual(["a", "b", "d"]);
    expect(s.onTabCents).toBe(4760);
    expect(s.notOnTabCents).toBe(9130 + 6490);
    expect(s.totalCents).toBe(4760 + 9130 + 6490);
  });
});

describe("parseReceiptName", () => {
  const d = (day: number, month: number, year: number) => ({ day, month, year });

  it("reads the standard shape", () => {
    expect(parseReceiptName("Shop_€22.22_10.06.2026.pdf")).toEqual({ vendor: "Shop", amountCents: 2222, date: d(10, 6, 2026) });
  });
  it("reads a grouped amount and a (n) suffix", () => {
    expect(parseReceiptName("Hotel_€1,607.40_22.09.2026(2).pdf")).toEqual({ vendor: "Hotel", amountCents: 160740, date: d(22, 9, 2026) });
  });
  it("ignores a trailing junk suffix after .pdf", () => {
    expect(parseReceiptName("Shop_€77.15_19.03.2026.pdf ((")?.amountCents).toBe(7715);
  });
  it("allows a space after the underscore", () => {
    expect(parseReceiptName("Grill_ €333.33_05.06.2026.pdf")).toEqual({ vendor: "Grill", amountCents: 33333, date: d(5, 6, 2026) });
  });
  it("reads an amount with no cents", () => {
    expect(parseReceiptName("Taxi_€111_08.05.2026.pdf")?.amountCents).toBe(11100);
  });
  it("reads MM.DD.YYYY when the first part is over 12", () => {
    expect(parseReceiptName("Shop_€44.44_09.18.2026.pdf")?.date).toEqual(d(18, 9, 2026));
  });
  it("keeps DD.MM.YYYY when both parts could be a month", () => {
    expect(parseReceiptName("Shop_€5.00_06.07.2026.pdf")?.date).toEqual(d(6, 7, 2026));
  });
  it("takes the sum of + amounts", () => {
    expect(parseReceiptName("Ride_€13.45+€3.20_18.06.2026.pdf")).toEqual({ vendor: "Ride", amountCents: 1665, date: d(18, 6, 2026) });
  });
  it("keeps a vendor with spaces and a trailing note after the date", () => {
    expect(parseReceiptName("Big Shop_€44.00_02.07.2026 (cups only).pdf")?.vendor).toBe("Big Shop");
  });
  it("returns null for a name that is not a receipt name", () => {
    expect(parseReceiptName("scan0001.pdf")).toBeNull();
    expect(parseReceiptName("Shop_€5.00_31.02.2026.pdf")).toBeNull();
  });
});

describe("runDuplicateScan", () => {
  const baseOpts = { year: 2026, sheetLabel: "TEST COPY", driveLabel: "TEST", isProduction: false, today: "2026-10-27" };

  function ports(over: Partial<DuplicateScanPorts> = {}): DuplicateScanPorts & { written: { name: string; text: string }[] } {
    const written: { name: string; text: string }[] = [];
    return {
      listFolders: async () => [
        folder(6, [
          { id: "a", name: "Brotmuster_€33.60_11.06.2026.pdf", md5Checksum: "m1" },
          { id: "b", name: "Brotmuster_€33.60_11.06.2026(2).pdf", md5Checksum: "m1" },
          { id: "c", name: "Spare_€10.00_06.06.2026.pdf", md5Checksum: "m3" },
          { id: "d", name: "Missing_€3.00_07.06.2026.pdf", md5Checksum: "m4" },
          { id: "e", name: "Nobody_€1.11_08.06.2026.pdf", md5Checksum: "m5" },
          { id: "f", name: "scan0001.pdf", md5Checksum: "m6" },
        ]),
      ],
      readTabs: async () => [
        tab("(6) June 2026", [
          row("11.06.2026", "Brotmuster", "-€33.60", chip(view("a"))),
          row("06.06.2026", "Spare", "-€10.00", chip(view("a"))),
          row("07.06.2026", "Missing", "-€3.00"),
        ]),
        { title: "Cash", cells: [] },
      ],
      loadManifest: () => null,
      reportExists: () => false,
      writeReport: (name, text) => {
        written.push({ name, text });
        return `/reports/${name}`;
      },
      written,
      ...over,
    };
  }

  it("runs end to end with fakes and builds the report text", async () => {
    const p = ports();
    const out = await runDuplicateScan(p, baseOpts);
    expect(out.reportPath).toBe("/reports/duplicate-scan-2026-10-27-test-copy.md");
    expect(out.fileCount).toBe(6);
    expect(out.folderCount).toBe(1);
    const text = p.written[0]!.text;
    expect(text).toContain("# ACU Int'l Books: Duplicate scan");
    expect(text).toContain("## Same content");
    expect(text).toContain("Brotmuster_€33.60_11.06.2026(2).pdf");
    expect(text).toContain("## Not linked");
    expect(text).toContain("### Spare copies");
    expect(text).toContain("### Likely missing chip");
    expect(text).toContain("### Possibly paid in cash");
    expect(text).toContain("Nobody_€1.11_08.06.2026.pdf");
    expect(text).toContain("### No row found");
    expect(text).toContain("scan0001.pdf");
    expect(text).toContain("## Linked twice");
  });

  it("puts the possibly-cash files and the cash-balance unaccounted figure in the report", async () => {
    const withdrawal: CellInfo[] = [cell("02.06.2026"), cell("Bank"), cell("-€500.00"), cell("CASH WITHDRAW"), EMPTY_CELL, EMPTY_CELL];
    const p = ports({
      listFolders: async () => [folder(6, [{ id: "n1", name: "Suppenmuster_€62.40_17.06.2026.pdf" }, { id: "n2", name: "Suppenmuster_€37.50_12.06.2026.pdf" }, { id: "k", name: "Kept_€37.50_12.06.2026.pdf" }])],
      readTabs: async () => [
        { title: "(6) June 2026", cells: [HEADER, withdrawal] },
        cashTab([
          cashRow("02.06.2026", "Bank", "€500.00", "").map((c, i) => (i === 3 ? cell("CASH WITHDRAW") : c)),
          cashRow("12.06.2026", "Bakery", "€37.50", "CASH PAYMENT", chip(view("k"))),
        ]),
      ],
      loadManifest: () => ({
        entries: [{ fileId: "m", driveName: "m.pdf", md5: "x", localPath: "/tmp/m.pdf", status: "new", read: { vendor: "Bakery", amount: "€26.00", date: "10.06.2026", kind: "receipt", paidBy: "cash" } }],
      }),
    });
    const out = await runDuplicateScan(p, baseOpts);
    expect(out.cashUnaccountedCents).toBe(43650);
    const text = p.written[0]!.text;
    expect(text).toContain("### Possibly paid in cash (2)");
    expect(text).toContain("Suppenmuster_€62.40_17.06.2026.pdf");
    expect(text).toContain("Cash row 2");
    expect(text).toContain("Not on the Cash tab: €62.40");
    expect(text).toContain("unaccounted €436.50");
  });

  it("says what the unaccounted figure is made of as cash-balance does, with cash carried over and card fees", async () => {
    const withdrawal: CellInfo[] = [cell("02.06.2026"), cell("Bank"), cell("-€111.00"), cell("CASH WITHDRAW"), EMPTY_CELL, EMPTY_CELL];
    const taken = cashRow("02.06.2026", "Bank", "€111.00", "").map((c, i) => (i === 3 ? cell("CASH WITHDRAW") : c));
    const carried = cashRow("01.06.2026", "", "€33.30", "CASH CARRIED OVER");
    const fee = cashRow("02.06.2026", "Bank", "€4.44", "CARD FEE");
    const said = async (bank: CellInfo[][], cash: CellInfo[][]) => {
      const p = ports({
        listFolders: async () => [folder(6, [{ id: "n1", name: "Musterladen_€22.22_17.06.2026.pdf" }])],
        readTabs: async () => [{ title: "(6) June 2026", cells: [HEADER, ...bank] }, cashTab(cash)],
      });
      return (await runDuplicateScan(p, baseOpts)).reportText;
    };
    const AND_WAITING = "and the cash receipts waiting in the manifest).";
    expect(await said([], [carried])).toContain(`unaccounted €33.30 (cash carried over less the Cash tab payments ${AND_WAITING}`);
    expect(await said([withdrawal], [carried, taken, fee])).toContain(
      `unaccounted €139.86 (cash withdrawn and carried over less the Cash tab payments, the card fees ${AND_WAITING}`,
    );
  });

  it("reports parts of a combined PDF in their own group", async () => {
    const p = ports({
      listFolders: async () => [folder(9, [{ id: "p1", name: "Hotel_€9.00_22.09.2026(1).pdf" }, { id: "m", name: "Hotel_€9.00_22.09.2026.pdf" }])],
      readTabs: async () => [tab("(9) September 2026", [row("22.09.2026", "Hotel", "-€9.00", chip(view("m")))])],
      loadManifest: () => ({
        entries: [{ fileId: "p1", driveName: "Hotel_€9.00_22.09.2026(1).pdf", md5: "x", localPath: "a", status: "filed", read: null, filed: { tab: "(9) September 2026", row: 2, name: "Hotel_€9.00_22.09.2026(1).pdf", merged: { fileId: "m", name: "Hotel_€9.00_22.09.2026.pdf" } } }],
      }),
    });
    await runDuplicateScan(p, baseOpts);
    const text = p.written[0]!.text;
    expect(text).toContain("### Parts of a combined PDF");
    expect(text).toContain("Hotel_€9.00_22.09.2026.pdf");
  });

  it("picks a new report name when one exists, and drops the test-copy tag on production", async () => {
    const taken = new Set(["duplicate-scan-2026-10-27.md"]);
    const p = ports({ reportExists: (n) => taken.has(n) });
    const out = await runDuplicateScan(p, { ...baseOpts, isProduction: true });
    expect(out.reportPath).toBe("/reports/duplicate-scan-2026-10-27-2.md");
  });

  it("says None for empty lists", async () => {
    const p = ports({ listFolders: async () => [], readTabs: async () => [] });
    await runDuplicateScan(p, baseOpts);
    expect(p.written[0]!.text).toContain("None.");
  });
});
