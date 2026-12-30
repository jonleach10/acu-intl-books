import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { formatMoney } from "../src/shared/money";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { AmazonSessionError } from "../src/tools/amazon-receipts/amazon/session";
import {
  amazonChangeWhy,
  amazonSummaryLine,
  type LoadedDocument,
  runAmazonReceipts,
  type RunOptions,
  type RunPorts,
  type RunResult,
} from "../src/tools/amazon-receipts/run";
import type { DocumentItems } from "../src/tools/amazon-receipts/invoices/items";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { amazonDocKey } from "../src/tools/amazon-receipts/upload";
import {
  AUGUST,
  cell,
  d,
  D01,
  D01_B,
  FakeAmazon,
  FakeDrive,
  FakeMerge,
  FakeSheets,
  filledCell,
  folderPath,
  inv,
  JULY,
  JULY_FOLDER,
  O1,
  O2,
  O3,
  type RowSpec,
  sheetRow,
  summaryDownload,
  summaryListing,
  TEST_DRIVE,
  TEST_SHEET,
  tx,
  YEAR_FOLDER,
} from "./amazon-receipts-fakes";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

interface World {
  sheets: FakeSheets;
  amazon: FakeAmazon;
  drive: FakeDrive;
  merge: FakeMerge;
  logs: string[];
  run: (over?: Partial<RunOptions>) => Promise<RunResult>;
}

function world(tabs: Record<string, RowSpec[]>): World {
  const sheets = new FakeSheets(tabs);
  const amazon = new FakeAmazon();
  const drive = new FakeDrive();
  const merge = new FakeMerge();
  const logs: string[] = [];
  const ports: RunPorts = { sheets, amazon, drive, merge: merge.merge, log: (line) => logs.push(line) };
  const run = (over: Partial<RunOptions> = {}) =>
    runAmazonReceipts(ports, {
      vendorName: "Amazon",
      windowDays: 3,
      dryRun: false,
      tab: null,
      since: null,
      folderPath,
      downloads: "/demo/downloads",
      targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
      ...over,
    });
  return { sheets, amazon, drive, merge, logs, run };
}

const kinds = (r: RunResult) => r.needsYou.map((n) => n.kind);
const names = (w: World) => w.drive.uploads.map((u) => u.name);

describe("runAmazonReceipts: guard and nothing pending", () => {
  it("refuses a live production target before any port is called", async () => {
    const boom = new Proxy({}, { get: () => () => { throw new Error("port called"); } }) as never;
    const ports: RunPorts = { sheets: boom, amazon: boom, drive: boom, log: () => { throw new Error("port called"); } };
    const options: RunOptions = {
      vendorName: "Amazon", windowDays: 3, dryRun: false, tab: null, since: null, folderPath, downloads: "/demo/downloads",
      targets: { sheet: { id: "p", isProduction: true, label: "PRODUCTION" }, drive: TEST_DRIVE, production: false },
    };
    await expect(runAmazonReceipts(ports, options)).rejects.toThrow(/Refusing to write to PRODUCTION/);
  });

  it("warns on a dry run against production, and runs", async () => {
    const w = world({ [JULY]: [{ receipt: filledCell("x") }] });
    const result = await w.run({ dryRun: true, targets: { sheet: { id: "p", isProduction: true, label: "PRODUCTION" }, drive: TEST_DRIVE, production: false } });
    expect(result.dryRun).toBe(true);
    expect(w.logs.some((l) => l.includes("PRODUCTION"))).toBe(true);
  });

  it("never calls Amazon when nothing is pending, and lists bad dates and bad amounts", async () => {
    const w = world({ [JULY]: [{ receipt: filledCell("x") }, { date: "08.06.2026" }, { amount: "lots" }] });
    const result = await w.run();
    expect(w.amazon.calls).toEqual({ collect: [], load: [], summary: [] });
    expect(kinds(result)).toEqual(["bad-date", "bad-amount"]);
    expect(result.window.start).toBeNull();
    expect(w.sheets.writes).toEqual([]);
  });

  it("throws for an unknown --tab and names the month tabs", async () => {
    const w = world({ [JULY]: [{}] });
    await expect(w.run({ tab: "(9) September 2026" })).rejects.toThrow(/No month tab named "\(9\) September 2026".*\(7\) July 2026/);
  });
});

describe("runAmazonReceipts: choosing and storing", () => {
  it("uploads an ordinary purchase to its month folder and writes a chip and House Items", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316)]);
    const result = await w.run();

    expect(names(w)).toEqual(["Amazon_€83.16_08.07.2026.pdf"]);
    expect(w.drive.folderName(w.drive.uploads[0]!.folderId)).toBe(JULY_FOLDER);
    expect(w.drive.uploads[0]!.localPath).toBe(`/dl/${O1}/invoice-inv1.pdf`);
    expect(w.sheets.cellAt(JULY, 1, 5).chipUris).toEqual([driveFileUrl(w.drive.files[0]!.id)]);
    expect(w.sheets.cellAt(JULY, 1, 3).text).toBe("House Items");
    expect(result.filled).toHaveLength(1);
    expect(result.filled[0]).toMatchObject({ case: "unique", fileStatus: "uploaded", orderId: O1, categorySet: true, note: null });
    expect(w.amazon.calls.summary).toEqual([]);
    expect(result.counts).toMatchObject({ filled: 1, newFiles: 1, reusedFiles: 0 });
  });

  it("collects from the oldest pending date minus 7 days", async () => {
    const w = world({ [JULY]: [{ date: "20.07.2026" }, { date: "14.07.2026" }] });
    await w.run();
    expect(w.amazon.calls.collect).toEqual([d(7)]);
  });

  it("loads the documents of an order once, however many rows use it", async () => {
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€10.00" }, { date: "09.07.2026", amount: "€20.00" }] });
    w.amazon.transactions = [tx({ day: 8, cents: 1000 }), tx({ day: 9, cents: 2000 })];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 3000)]);
    await w.run();
    expect(w.amazon.calls.load).toEqual([O1]);
  });

  it("with several invoices takes the one whose total equals the charge", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "a", 5000), inv(O1, "b", 8316)]);
    await w.run();
    expect(w.drive.uploads.map((u) => u.localPath)).toEqual([`/dl/${O1}/invoice-b.pdf`]);
  });

  it("sends ambiguous invoices to Needs you with the candidates, and writes nothing", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "a", 5000), inv(O1, "b", 6000)]);
    const result = await w.run();
    expect(result.needsYou).toHaveLength(1);
    expect(result.needsYou[0]).toMatchObject({ kind: "ambiguous-invoice", orderIds: [O1] });
    expect(result.needsYou[0]!.kind === "ambiguous-invoice" && result.needsYou[0]!.candidates).toHaveLength(2);
    expect(w.drive.uploads).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
  });

  it("sends an order without any document to Needs you", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    const result = await w.run();
    expect(kinds(result)).toEqual(["no-document"]);
  });

  it("downloads the summary only when chosen, and flags and notes the row", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [summaryListing(O1)]);
    w.amazon.summaries.set(O1, summaryDownload(O1, 8316));
    const result = await w.run();
    expect(w.amazon.calls.summary).toEqual([O1]);
    expect(w.drive.uploads[0]!.localPath).toBe(`/dl/${O1}/order-summary.pdf`);
    expect(result.filled[0]).toMatchObject({ case: "no-seller-invoice", note: "No seller invoice – Amazon order summary attached" });
    expect(w.sheets.cellAt(JULY, 1, 4).text).toBe("No seller invoice – Amazon order summary attached");
  });

  describe("a charge no seller invoiced", () => {
    // Three charges of one order; 10.00 and 20.00 have invoices, 5.00 has none (the 3.00 invoice is part of it).
    function leftoverWorld(summaryTotal: number | null) {
      const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€10.00" }, { date: "09.07.2026", amount: "€20.00" }, { date: "10.07.2026", amount: "€5.00" }] });
      w.amazon.transactions = [tx({ day: 8, cents: 1000 }), tx({ day: 9, cents: 2000 }), tx({ day: 10, cents: 500 })];
      w.amazon.orders.set(O1, [inv(O1, "a", 1000), inv(O1, "b", 2000), inv(O1, "c", 300), summaryListing(O1)]);
      w.amazon.summaries.set(O1, summaryDownload(O1, summaryTotal));
      return w;
    }

    it("attaches the order summary when every other charge of the order has its invoice", async () => {
      const w = leftoverWorld(3500);
      const result = await w.run();
      expect(result.needsYou).toEqual([]);
      expect(names(w)).toEqual(["Amazon_€10.00_08.07.2026.pdf", "Amazon_€20.00_09.07.2026.pdf", "Amazon_€5.00_10.07.2026.pdf"]);
      expect(w.drive.uploads[2]!.localPath).toBe(`/dl/${O1}/order-summary.pdf`);
      expect(result.filled[2]).toMatchObject({ case: "no-seller-invoice", note: "No seller invoice – Amazon order summary attached" });
    });

    it("leaves the charge to a person when the summary total is not the sum of the order's charges", async () => {
      for (const total of [9999, null]) {
        const w = leftoverWorld(total);
        const result = await w.run();
        expect(kinds(result)).toEqual(["ambiguous-invoice"]);
        expect(result.needsYou[0]).toMatchObject({ orderIds: [O1] });
        expect(result.needsYou[0]!.kind === "ambiguous-invoice" && result.needsYou[0]!.candidates.map((c) => c.id)).toEqual(["a", "b", "c"]);
        expect(names(w)).toEqual(["Amazon_€10.00_08.07.2026.pdf", "Amazon_€20.00_09.07.2026.pdf"]);
      }
    });

    it("lists no items for the leftover charge, since the summary's items are the whole order's", async () => {
      const w = leftoverWorld(3500);
      const items: DocumentItems = { items: [{ name: "Bohnen", quantity: 2, grossCents: 500 }, { name: "Teller", quantity: 5, grossCents: 3000 }], discountCents: 0 };
      w.amazon.summaries.set(O1, { ...summaryDownload(O1, 3500), items });
      const result = await w.run();
      expect(result.filled[2]).toMatchObject({ case: "no-seller-invoice", note: "No seller invoice – Amazon order summary attached" });
      expect(result.filled[2]!.items).toBeUndefined();
    });

    it("gives the same case in a dry run, with nothing uploaded", async () => {
      const w = leftoverWorld(3500);
      const result = await w.run({ dryRun: true });
      expect(result.filled.map((f) => f.case)).toEqual(["unique", "unique", "no-seller-invoice"]);
      expect(w.drive.uploads).toEqual([]);
    });
  });

  it("gets a Prime fee through downloadSummary, labelled prime, and never lists a D01 order", async () => {
    const w = world({ [JULY]: [{ date: "14.07.2026", amount: "€6.20" }] });
    w.amazon.transactions = [tx({ day: 14, cents: 620, orderIds: [D01], descriptor: "AMZNPrime DE" })];
    w.amazon.summaries.set(D01, summaryDownload(D01, 620));
    const result = await w.run();
    expect(w.amazon.calls.load).toEqual([]);
    expect(w.amazon.calls.summary).toEqual([D01]);
    expect(names(w)).toEqual(["Amazon_€6.20_14.07.2026.pdf"]);
    expect(result.filled[0]).toMatchObject({ case: "prime", orderId: D01 });
  });

  it("labels a D01 order with another descriptor as digital", async () => {
    const w = world({ [JULY]: [{ date: "14.07.2026", amount: "€3.40" }] });
    w.amazon.transactions = [tx({ day: 14, cents: 340, orderIds: [D01], descriptor: "Amazon.de" })];
    const result = await w.run();
    expect(result.filled[0]).toMatchObject({ case: "digital" });
    expect(w.amazon.calls.load).toEqual([]);
  });

  it("gives two Prime months two separate files and no shared flag", async () => {
    const w = world({ [JULY]: [{ date: "14.07.2026", amount: "€6.20" }], [AUGUST]: [{ date: "14.08.2026", amount: "€6.20" }] });
    w.amazon.transactions = [
      tx({ day: 14, month: 7, cents: 620, orderIds: [D01], descriptor: "AMZNPrime DE" }),
      tx({ day: 14, month: 8, cents: 620, orderIds: [D01_B], descriptor: "AMZNPrime DE" }),
    ];
    w.amazon.summaries.set(D01, summaryDownload(D01, 620));
    w.amazon.summaries.set(D01_B, summaryDownload(D01_B, 620));
    const result = await w.run();
    expect(names(w).sort()).toEqual(["Amazon_€6.20_14.07.2026.pdf", "Amazon_€6.20_14.08.2026.pdf"]);
    expect(result.flags.sharedInvoices).toEqual([]);
  });

  it("does not group the order summaries of two different orders as one shared invoice", async () => {
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€10.00" }, { date: "09.07.2026", amount: "€20.00" }] });
    w.amazon.transactions = [tx({ day: 8, cents: 1000, orderIds: [O1] }), tx({ day: 9, cents: 2000, orderIds: [O2] })];
    w.amazon.orders.set(O1, [summaryListing(O1)]);
    w.amazon.orders.set(O2, [summaryListing(O2)]);
    const result = await w.run();
    expect(result.flags.sharedInvoices).toEqual([]);
    expect(w.drive.uploads).toHaveLength(2);
    expect(result.filled.map((f) => f.note)).toEqual(Array(2).fill("No seller invoice – Amazon order summary attached"));
  });
});

describe("runAmazonReceipts: shared invoices", () => {
  const twoCharges = (): World => {
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€74.50" }, { date: "09.07.2026", amount: "€43.57" }] });
    w.amazon.transactions = [tx({ day: 8, cents: 7450 }), tx({ day: 9, cents: 4357 })];
    return w;
  };

  it("gives one upload named with the total and the earliest date, the same chip twice, and a covers note", async () => {
    const w = twoCharges();
    w.amazon.orders.set(O1, [inv(O1, "inv11807", 11_807)]);
    const result = await w.run();
    expect(names(w)).toEqual(["Amazon_€118.07_08.07.2026.pdf"]);
    expect(w.sheets.cellAt(JULY, 1, 5).chipUris).toEqual(w.sheets.cellAt(JULY, 2, 5).chipUris);
    const note = `1 invoice covers 2 charges · order ${O1}`;
    expect(result.filled.map((f) => [f.case, f.note])).toEqual([["shared-invoice", note], ["shared-invoice", note]]);
    expect(result.flags.sharedInvoices).toMatchObject([{ orderId: O1, totalCents: 11_807, chargedCents: 11_807, gapCents: 0 }]);
  });

  it("reuses the file of a filled row from an earlier run and counts it in the note", async () => {
    const w = twoCharges();
    w.amazon.orders.set(O1, [inv(O1, "inv11807", 11_807)]);
    const folder = w.drive.addPath(folderPath(2026, 7));
    const earlier = w.drive.addFile(folder, "Amazon_€118.07_08.07.2026.pdf", { amazonDocKey: amazonDocKey(O1, "inv11807") });
    w.sheets.grids.get(JULY)![1]![5] = filledCell(earlier.id);
    const result = await w.run();
    expect(w.drive.uploads).toEqual([]);
    expect(result.filled).toHaveLength(1);
    expect(result.filled[0]).toMatchObject({ fileStatus: "reused", note: `1 invoice covers 2 charges · order ${O1}` });
    expect(result.filled[0]!.file.id).toBe(earlier.id);
  });

  it("flags a shared invoice whose total is not matched by its charges", async () => {
    const w = twoCharges();
    w.amazon.orders.set(O1, [inv(O1, "inv16000", 16_000)]);
    const result = await w.run();
    expect(result.flags.sharedInvoices[0]).toMatchObject({ gapCents: 4193 });
  });

  it("puts a shared invoice with an unknown total in Needs you and fills nothing", async () => {
    const w = twoCharges();
    w.amazon.orders.set(O1, [inv(O1, "inv", null)]);
    const result = await w.run();
    expect(kinds(result)).toEqual(["shared-total-unknown", "shared-total-unknown"]);
    expect(result.filled).toEqual([]);
    expect(w.drive.uploads).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
  });

  it.each([0, -500])("puts one whose total is %i cents in Needs you, and goes on with every other row", async (total) => {
    const w = world({ [JULY]: [{}, { date: "09.07.2026", amount: "€20.00" }, { date: "10.07.2026", amount: "€30.00" }] });
    w.amazon.transactions = [
      tx({}),
      tx({ day: 9, cents: 2000 }),
      tx({ day: 10, cents: 3000, orderIds: [O2] }),
    ];
    w.amazon.orders.set(O1, [inv(O1, "zero", total)]);
    w.amazon.orders.set(O2, [inv(O2, "other", 3000)]);
    const result = await w.run();
    expect(result.filled.map((f) => f.orderId)).toEqual([O2]);
    expect(names(w)).toEqual(["Amazon_€30.00_10.07.2026.pdf"]);
    const why = `Order ${O1}: 2 rows share its invoice, whose total is ${formatMoney(total)}, so nothing was attached; check the order on Amazon`;
    expect(result.needsYou).toMatchObject([1, 2].map((rowIndex) => ({ kind: "error", row: { rowIndex }, message: why })));
  });

  it("counts a refund in the sentence, and says it for an order summary too", async () => {
    const w = world({ [JULY]: [{ amount: "€10.00" }, { date: "09.07.2026", amount: "€20.00" }, { date: "10.07.2026", amount: "€5.00", category: "Refund" }] });
    w.amazon.transactions = [tx({ cents: 1000 }), tx({ day: 9, cents: 2000 }), tx({ day: 10, cents: 500, kind: "refund" })];
    w.amazon.orders.set(O1, [inv(O1, "zero", 0)]);
    const messages = async () => (await w.run()).needsYou.map((n) => (n.kind === "error" ? n.message : n.kind));
    expect(await messages()).toEqual(Array(3).fill(expect.stringContaining("3 rows share its invoice, whose total is €0.00,")));

    w.amazon.transactions.pop();
    w.amazon.orders.set(O1, [summaryListing(O1)]);
    w.amazon.summaries.set(O1, summaryDownload(O1, 0));
    expect((await messages()).filter((m) => m !== "unmatched")).toEqual(Array(2).fill(expect.stringContaining("share its order summary, whose total is €0.00,")));
  });

  it.each([
    ["one charge's only invoice", [inv(O1, "zero", 0)], "Amazon_€118.07_08.07.2026.pdf"],
    ["one of the invoices that add up to a charge", [inv(O1, "a", 11_807), inv(O1, "zero", 0)], null],
  ])("a total of zero ends no run when it is %s", async (_what, documents, name) => {
    const w = world({ [JULY]: [{ amount: "€118.07" }, { date: "10.07.2026", amount: "€30.00" }] });
    w.amazon.transactions = [tx({ cents: 11_807 }), tx({ day: 10, cents: 3000, orderIds: [O2] })];
    w.amazon.orders.set(O1, documents);
    w.amazon.orders.set(O2, [inv(O2, "other", 3000)]);
    const result = await w.run();
    expect(result.filled.map((f) => f.orderId)).toContain(O2);
    // A name for one row has the bank line's amount in it, never the invoice's.
    if (name) expect(names(w)).toContain(name);
    expect(names(w).join()).not.toContain("€0.00");
  });

  it("counts a bundled PDF listed in two orders of one transaction once", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx({ orderIds: [O2, O1] })];
    w.amazon.orders.set(O1, [inv(O1, "bundle", 8316)]);
    w.amazon.orders.set(O2, [inv(O2, "bundle", 8316)]);
    const result = await w.run();
    expect(result.filled).toHaveLength(1);
    expect(w.drive.uploads[0]!.appProperties).toEqual({ amazonDocKey: amazonDocKey(O1, "bundle") });
  });
});

describe("runAmazonReceipts: refunds", () => {
  const refundRow: RowSpec = { date: "20.07.2026", amount: "€12.35", category: "Refund" };

  it("gives a refund its credit note", async () => {
    const w = world({ [JULY]: [refundRow] });
    w.amazon.transactions = [tx({ day: 20, kind: "refund", cents: 1235 })];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 3000), inv(O1, "cn1", 1235, "credit-note")]);
    const result = await w.run();
    expect(w.drive.uploads.map((u) => u.localPath)).toEqual([`/dl/${O1}/credit-note-cn1.pdf`]);
    expect(names(w)).toEqual(["Amazon_€12.35_20.07.2026.pdf"]);
    expect(result.filled[0]).toMatchObject({ case: "refund", categorySet: false });
  });

  it("reuses the purchase file already in Drive for a refund fallback", async () => {
    const w = world({ [JULY]: [refundRow] });
    w.amazon.transactions = [tx({ day: 20, kind: "refund", cents: 1235 })];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 3000)]);
    const folder = w.drive.addPath(folderPath(2026, 7));
    w.drive.addFile(folder, "Amazon_€30.00_02.07.2026.pdf", { amazonDocKey: amazonDocKey(O1, "inv1") });
    const result = await w.run();
    expect(w.drive.uploads).toEqual([]);
    expect(result.filled[0]).toMatchObject({ case: "refund-fallback", fileStatus: "reused", note: "Refund – original invoice attached" });
    expect(result.filled[0]!.file.name).toBe("Amazon_€30.00_02.07.2026.pdf");
  });

  it("gives two refunds facing two same-total credit notes one each", async () => {
    const w = world({ [JULY]: [{ ...refundRow, date: "20.07.2026" }, { ...refundRow, date: "21.07.2026" }] });
    w.amazon.transactions = [tx({ day: 20, kind: "refund", cents: 1235 }), tx({ day: 21, kind: "refund", cents: 1235 })];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 5000), inv(O1, "cn2", 1235, "credit-note"), inv(O1, "cn1", 1235, "credit-note")]);
    await w.run();
    expect(w.drive.uploads.map((u) => u.localPath)).toEqual([`/dl/${O1}/credit-note-cn1.pdf`, `/dl/${O1}/credit-note-cn2.pdf`]);
  });
});

describe("runAmazonReceipts: names and reuse", () => {
  it("numbers a name that is already in the folder", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316)]);
    w.drive.addFile(w.drive.addPath(folderPath(2026, 7)), "Amazon_€83.16_08.07.2026.pdf");
    await w.run();
    expect(names(w)).toEqual(["Amazon_€83.16_08.07.2026(2).pdf"]);
  });

  it("numbers two new identical names (1) and (2)", async () => {
    const w = world({ [JULY]: [{}, {}] });
    w.amazon.transactions = [tx({ orderIds: [O1] }), tx({ orderIds: [O2] })];
    w.amazon.orders.set(O1, [inv(O1, "a", 8316)]);
    w.amazon.orders.set(O2, [inv(O2, "b", 8316)]);
    await w.run();
    expect(names(w).sort()).toEqual(["Amazon_€83.16_08.07.2026(1).pdf", "Amazon_€83.16_08.07.2026(2).pdf"]);
  });

  it("uploads nothing for a file already tagged with the document, and marks it reused", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316)]);
    const existing = w.drive.addFile(w.drive.addPath(folderPath(2026, 7)), "Old name.pdf", { amazonDocKey: amazonDocKey(O1, "inv1") });
    const result = await w.run();
    expect(w.drive.uploads).toEqual([]);
    expect(result.filled[0]).toMatchObject({ fileStatus: "reused", file: { id: existing.id, name: "Old name.pdf" } });
    expect(result.counts).toMatchObject({ filled: 1, reusedFiles: 1, newFiles: 0 });
  });
});

describe("runAmazonReceipts: failures", () => {
  it("turns the rows of an order that fails to load into errors, and fills the others", async () => {
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€10.00" }, { date: "09.07.2026", amount: "€20.00" }] });
    w.amazon.transactions = [tx({ day: 8, cents: 1000, orderIds: [O1] }), tx({ day: 9, cents: 2000, orderIds: [O2] })];
    w.amazon.orders.set(O1, [inv(O1, "a", 1000)]);
    w.amazon.failOrder.add(O2);
    const result = await w.run();
    expect(result.filled).toHaveLength(1);
    expect(result.needsYou).toMatchObject([{ kind: "error", row: { rowIndex: 2 } }]);
    expect(result.needsYou[0]!.kind === "error" && result.needsYou[0]!.message).toContain(O2);
  });

  it("stops loading after a session lapse, but finishes the orders already loaded", async () => {
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€10.00" }, { date: "09.07.2026", amount: "€20.00" }, { date: "10.07.2026", amount: "€30.00" }] });
    w.amazon.transactions = [tx({ day: 8, cents: 1000, orderIds: [O1] }), tx({ day: 9, cents: 2000, orderIds: [O2] }), tx({ day: 10, cents: 3000, orderIds: [O3] })];
    w.amazon.orders.set(O1, [inv(O1, "a", 1000)]);
    w.amazon.sessionLapseAt = O2;
    const result = await w.run();
    expect(w.amazon.calls.load).toEqual([O1, O2]);
    expect(result.sessionLapsed).toBe("signin");
    expect(result.filled.map((f) => f.row.rowIndex)).toEqual([1]);
    expect(result.needsYou.map((n) => [n.kind, n.row.rowIndex])).toEqual([["error", 2], ["error", 3]]);
    expect(result.needsYou[1]!.kind === "error" && result.needsYou[1]!.message).toMatch(/session lapsed/i);
  });

  it("is fatal when the session lapses while collecting transactions, and writes nothing", async () => {
    const w = world({ [JULY]: [{}, { date: "08.06.2026" }] });
    w.amazon.collectError = new AmazonSessionError("Not signed in", "signin");
    const result = await w.run();
    expect(result.fatal).toMatch(/session lapsed/i);
    expect(result.problems.join("\n")).toContain("Sign in to Amazon in the app");
    expect(kinds(result)).toEqual(["bad-date"]);
    expect(w.drive.uploads).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
  });

  // The command line's words don't depend on the kind, and an unknown page's address stays in them for support.
  describe.each(["signin", "captcha", "foreign"] as const)("a session that lapsed by %s", (kind) => {
    const message = "Transactions: Amazon redirected to https://elsewhere.example.test/demo";

    it("is in the result, with the same words, when it lapses while collecting", async () => {
      const w = world({ [JULY]: [{}] });
      w.amazon.collectError = new AmazonSessionError(message, kind);
      const result = await w.run();
      expect(result.sessionLapsed).toBe(kind);
      expect(result.fatal).toBe(`Amazon session lapsed. Sign in to Amazon in the app (${message})`);
      expect(result.problems).toEqual(["Amazon session lapsed. Sign in to Amazon in the app"]);
    });

    it("is in the result, with the same words, when it lapses while loading", async () => {
      const w = world({ [JULY]: [{}] });
      w.amazon.transactions = [tx()];
      w.amazon.sessionLapseAt = O1;
      w.amazon.sessionLapse = new AmazonSessionError(message, kind);
      const result = await w.run();
      expect(result.sessionLapsed).toBe(kind);
      expect(result.fatal).toBeNull();
      expect(result.needsYou).toMatchObject([{ kind: "error", message: "Amazon session lapsed. Sign in to Amazon in the app" }]);
    });
  });

  it("has no lapse in its result when Amazon answered throughout", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "a", 8316)]);
    expect((await w.run()).sessionLapsed).toBeNull();
  });

  it("turns the rows of a folder whose upload fails into errors, and writes the other folders", async () => {
    const w = world({ [JULY]: [{}], [AUGUST]: [{ date: "08.08.2026" }] });
    w.amazon.transactions = [tx({ month: 7, orderIds: [O1] }), tx({ month: 8, orderIds: [O2] })];
    w.amazon.orders.set(O1, [inv(O1, "a", 8316)]);
    w.amazon.orders.set(O2, [inv(O2, "b", 8316)]);
    w.drive.failFolder = JULY_FOLDER;
    const result = await w.run();
    expect(result.filled.map((f) => f.row.tab)).toEqual([AUGUST]);
    expect(result.needsYou).toMatchObject([{ kind: "error", row: { tab: JULY } }]);
    expect(w.sheets.writes.map((x) => x.title)).toEqual([AUGUST]);
  });

  it("turns the rows of a tab whose write throws into errors, and writes the other tab", async () => {
    const w = world({ [JULY]: [{}], [AUGUST]: [{ date: "08.08.2026" }] });
    w.amazon.transactions = [tx({ month: 7, orderIds: [O1] }), tx({ month: 8, orderIds: [O2] })];
    w.amazon.orders.set(O1, [inv(O1, "a", 8316)]);
    w.amazon.orders.set(O2, [inv(O2, "b", 8316)]);
    w.sheets.throwOnTab = JULY;
    const result = await w.run();
    expect(result.filled.map((f) => f.row.tab)).toEqual([AUGUST]);
    expect(result.needsYou).toMatchObject([{ kind: "error", row: { tab: JULY } }]);
    expect(w.sheets.writes.map((x) => x.title)).toEqual([AUGUST]);
  });

  it("reports a cell that shows something else after it was written as a problem", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316)]);
    w.sheets.onRead = (title, count, grid) => {
      if (title === JULY && count === 3) grid[1]![3] = cell("Office");
    };
    const result = await w.run();
    expect(result.filled).toHaveLength(1);
    expect(result.problems).toEqual([`${JULY} D2: expected "House Items", found "Office"`]);
    expect(result.counts.problems).toBe(1);
  });

  it("turns a row filled by hand while the run was working into a sheet-skip, and lists the new file as left in Drive", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316)]);
    w.sheets.onRead = (title, count, grid) => {
      if (title === JULY && count === 2) grid[1]![5] = cell("by hand");
    };
    const result = await w.run();
    expect(result.filled).toEqual([]);
    expect(result.needsYou).toHaveLength(1);
    const skip = result.needsYou[0]!;
    expect(skip).toMatchObject({ kind: "sheet-skip", reason: "receipt-filled", found: "by hand" });
    expect(skip.kind === "sheet-skip" && skip.leftInDrive?.name).toBe("Amazon_€83.16_08.07.2026.pdf");
    expect(w.drive.uploads).toHaveLength(1);
  });
});

describe("runAmazonReceipts: scope, dry run and Needs you", () => {
  it("with --tab still lets a filled row in another tab take its charge, and writes only the chosen tab", async () => {
    const w = world({
      [JULY]: [{ date: "31.07.2026", amount: "€10.00" }],
      [AUGUST]: [{ date: "01.08.2026", amount: "€10.00", receipt: filledCell("old") }],
    });
    w.amazon.transactions = [tx({ day: 30, cents: 1000, orderIds: [O1] }), tx({ day: 31, cents: 1000, orderIds: [O2] })];
    w.amazon.orders.set(O1, [inv(O1, "a", 1000)]);
    w.amazon.orders.set(O2, [inv(O2, "b", 1000)]);
    const result = await w.run({ tab: JULY });
    expect(result.filled).toMatchObject([{ orderId: O1, case: "identical-group" }]);
    expect(w.sheets.writes.map((x) => x.title)).toEqual([JULY]);
    expect(w.amazon.calls.load).toEqual([O1]);
  });

  it("makes no uploads or writes in a dry run, and gives the same names and cases as a live run", async () => {
    const build = (): World => {
      const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€74.50" }, { date: "09.07.2026", amount: "€43.57" }, { date: "10.07.2026", amount: "€5.00" }] });
      w.amazon.transactions = [tx({ day: 8, cents: 7450 }), tx({ day: 9, cents: 4357 }), tx({ day: 10, cents: 500, orderIds: [O2] })];
      w.amazon.orders.set(O1, [inv(O1, "inv11807", 11_807)]);
      w.amazon.orders.set(O2, [summaryListing(O2)]);
      return w;
    };
    const summarise = (r: RunResult) => r.filled.map((f) => [f.row.rowIndex, f.file.name, f.case, f.note]);

    const dry = build();
    const dryResult = await dry.run({ dryRun: true });
    expect(dry.drive.uploads).toEqual([]);
    expect(dry.sheets.writes).toEqual([]);
    expect(dryResult.filled.every((f) => f.fileStatus === "would-upload")).toBe(true);

    const live = build();
    const liveResult = await live.run();
    expect(summarise(dryResult)).toEqual(summarise(liveResult));
    expect(liveResult.filled).toHaveLength(3);
  });

  it("lists unmatched, ambiguous and bad-date rows in Needs you, with the candidates of an ambiguous row", async () => {
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€83.16" }, { date: "15.07.2026", amount: "€11.11" }, { date: "08.06.2026" }] });
    w.amazon.transactions = [tx({ day: 8, orderIds: [O1] }), tx({ day: 7, orderIds: [O2] })];
    const result = await w.run();
    expect(kinds(result)).toEqual(["bad-date", "ambiguous", "unmatched"]);
    const ambiguous = result.needsYou.find((n) => n.kind === "ambiguous");
    expect(ambiguous && ambiguous.kind === "ambiguous" && ambiguous.candidates).toHaveLength(2);
    expect(result.counts.needsYou).toMatchObject({ "bad-date": 1, ambiguous: 1, unmatched: 1 });
  });
});

describe("runAmazonReceipts: combined invoices", () => {
  const build = (amount = "€36.15", cents = 3615) => {
    const w = world({ [JULY]: [{ amount }] });
    w.amazon.transactions = [tx({ cents })];
    return w;
  };

  it("merges invoices whose totals sum to the charge into one upload, parts in id order", async () => {
    const w = build();
    w.amazon.orders.set(O1, [inv(O1, "invB", 2615), inv(O1, "invA", 1000)]);
    const result = await w.run();

    expect(w.merge.calls).toHaveLength(1);
    expect(w.merge.calls[0]!.paths).toEqual([`/dl/${O1}/invoice-invA.pdf`, `/dl/${O1}/invoice-invB.pdf`]);
    expect(names(w)).toEqual(["Amazon_€36.15_08.07.2026 (combined 2).pdf"]);
    expect(w.drive.uploads).toHaveLength(1);
    expect(w.drive.uploads[0]!.localPath).toBe(w.merge.calls[0]!.outPath);
    expect(w.merge.calls[0]!.outPath).toMatch(new RegExp(`^/demo/downloads/${O1}/combined-[0-9a-f]{16}\\.pdf$`));
    expect(result.needsYou).toEqual([]);
    expect(result.filled[0]).toMatchObject({ case: "combined", fileStatus: "uploaded", orderId: O1, categorySet: true });
    expect(w.sheets.cellAt(JULY, 1, 5).chipUris).toEqual([driveFileUrl(w.drive.files[0]!.id)]);
    expect(w.sheets.cellAt(JULY, 1, 3).text).toBe("House Items");
  });

  it("takes invoices from several orders of one charge", async () => {
    const w = build();
    w.amazon.transactions = [tx({ cents: 3615, orderIds: [O2, O1] })];
    w.amazon.orders.set(O1, [inv(O1, "invB", 2615)]);
    w.amazon.orders.set(O2, [inv(O2, "invA", 1000)]);
    const result = await w.run();
    expect(w.merge.calls[0]!.paths).toEqual([`/dl/${O2}/invoice-invA.pdf`, `/dl/${O1}/invoice-invB.pdf`]);
    expect(result.filled[0]).toMatchObject({ case: "combined", orderId: O1 });
  });

  it("tags the file with a key that stays the same, so a second run reuses it", async () => {
    const w = build();
    w.amazon.orders.set(O1, [inv(O1, "invA", 1000), inv(O1, "invB", 2615)]);
    const first = await w.run();
    expect(first.filled[0]!.docKey).toMatch(new RegExp(`^${O1}/combined-[0-9a-f]{16}$`));
    expect(w.drive.files[0]!.appProperties).toEqual({ amazonDocKey: first.filled[0]!.docKey });

    w.sheets.grids.get(JULY)![1]![5] = cell(""); // the chip is gone; the Drive file is not
    const second = await w.run();
    expect(w.drive.uploads).toHaveLength(1);
    expect(second.filled[0]).toMatchObject({ case: "combined", fileStatus: "reused", docKey: first.filled[0]!.docKey });
  });

  it("gives a set the key files already in Drive carry", async () => {
    // The value itself: another way of making it would upload every combined file again.
    const w = build();
    w.amazon.orders.set(O1, [inv(O1, "a", 1000), inv(O1, "b", 2615)]);
    expect((await w.run()).filled[0]!.docKey).toBe(`${O1}/combined-8e4f9a8d016cec32`);
  });

  it("stays ambiguous with three invoices where no set sums to the charge, and merges nothing", async () => {
    const w = build();
    w.amazon.orders.set(O1, [inv(O1, "a", 1000), inv(O1, "b", 2000), inv(O1, "c", 300)]);
    const result = await w.run();
    expect(kinds(result)).toEqual(["ambiguous-invoice"]);
    expect(w.merge.calls).toEqual([]);
    expect(w.drive.uploads).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
  });

  it("does not combine when a total is unreadable", async () => {
    const w = build();
    w.amazon.orders.set(O1, [inv(O1, "a", 1000), inv(O1, "b", 2615), inv(O1, "c", null)]);
    const result = await w.run();
    expect(kinds(result)).toEqual(["ambiguous-invoice"]);
    expect(w.merge.calls).toEqual([]);
  });

  it("puts a failed merge in Needs you as an error and uploads nothing", async () => {
    const w = build();
    w.amazon.orders.set(O1, [inv(O1, "a", 1000), inv(O1, "b", 2615)]);
    w.merge.failWith = new Error("broken PDF");
    const result = await w.run();
    expect(result.needsYou).toMatchObject([{ kind: "error", message: expect.stringContaining("broken PDF") }]);
    expect(w.drive.uploads).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
  });

  it("errors a part that was not downloaded", async () => {
    const w = build();
    w.amazon.orders.set(O1, [inv(O1, "a", 1000), { ...inv(O1, "b", 2615), localPath: null }]);
    const result = await w.run();
    expect(result.needsYou).toMatchObject([{ kind: "error", message: expect.stringContaining("was not downloaded") }]);
    expect(w.merge.calls).toEqual([]);
  });

  it("gives the same name and case in a dry run, with nothing uploaded or written", async () => {
    const w = build();
    w.amazon.orders.set(O1, [inv(O1, "a", 1000), inv(O1, "b", 2615)]);
    const result = await w.run({ dryRun: true });
    expect(result.filled.map((f) => [f.case, f.file.name, f.fileStatus])).toEqual([["combined", "Amazon_€36.15_08.07.2026 (combined 2).pdf", "would-upload"]]);
    expect(w.drive.uploads).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
  });

  it("lists the items of all parts, and shares the discount over them", async () => {
    const w = build();
    const a: DocumentItems = { items: [{ name: "Kabel", quantity: 1, grossCents: 1000 }], discountCents: 0 };
    const b: DocumentItems = { items: [{ name: "Lampe", quantity: 1, grossCents: 2705 }], discountCents: 90 };
    w.amazon.orders.set(O1, [inv(O1, "a", 1000, "invoice", a), inv(O1, "b", 2615, "invoice", b)]);
    const result = await w.run();
    // 24.3 and 65.7: the cent left over goes to the second item, whose share lost more.
    expect(result.filled[0]!.items).toEqual([
      { name: "Kabel", quantity: 1, grossCents: 1000, discountShareCents: 24 },
      { name: "Lampe", quantity: 1, grossCents: 2705, discountShareCents: 66 },
    ]);
    expect(result.filled[0]!.note).toBe("Items: Kabel 10.00, Lampe 27.05 (-0.90)");
  });

  it("has no items when one part's items are unknown", async () => {
    const w = build();
    const a: DocumentItems = { items: [{ name: "Kabel", quantity: 1, grossCents: 1000 }], discountCents: 0 };
    w.amazon.orders.set(O1, [inv(O1, "a", 1000, "invoice", a), inv(O1, "b", 2615)]);
    const result = await w.run();
    expect(result.filled[0]!.items).toBeUndefined();
    expect(result.filled[0]!.note).toBeNull();
  });
});

describe("runAmazonReceipts: proposed combinations", () => {
  it("proposes the invoices that add up to an ambiguous charge, and attaches, uploads and writes nothing", async () => {
    const w = world({ [JULY]: [{ amount: "€36.15" }] });
    w.amazon.transactions = [tx({ cents: 3615 })];
    w.amazon.orders.set(O1, [inv(O1, "a", 1000), inv(O1, "b", 2615), inv(O1, "c", 300)]);
    const result = await w.run();

    expect(kinds(result)).toEqual(["ambiguous-invoice"]);
    expect(result.proposedCombinations).toHaveLength(1);
    const outcome = result.proposedCombinations[0]!.outcome;
    expect(outcome.kind === "proposal" && outcome.options.map((o) => o.charges.map((c) => [c.row.rowIndex, c.invoices.map((i) => i.id)]))).toEqual([[[1, ["a", "b"]]]]);
    expect(w.merge.calls).toEqual([]);
    expect(w.drive.uploads).toEqual([]);
    expect(w.sheets.writes).toEqual([]);
    expect(result.counts).toMatchObject({ filled: 0, newFiles: 0, needsYou: { "ambiguous-invoice": 1 } });
  });

  it("solves two open charges of one order together, leaving out the invoice a third charge took", async () => {
    // No invoice fits the €30.00 or the €26.00 charge alone, and all of them together fit neither, so
    // today both stay ambiguous; the €7.77 charge takes invoice e.
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€30.00" }, { date: "09.07.2026", amount: "€26.00" }, { date: "10.07.2026", amount: "€7.77" }] });
    w.amazon.transactions = [tx({ day: 8, cents: 3000 }), tx({ day: 9, cents: 2600 }), tx({ day: 10, cents: 777 })];
    w.amazon.orders.set(O1, [inv(O1, "a", 1000), inv(O1, "b", 2000), inv(O1, "d", 1500), inv(O1, "e", 777), inv(O1, "f", 1100)]);
    const result = await w.run();

    expect(result.filled.map((f) => f.row.rowIndex)).toEqual([3]);
    expect(kinds(result)).toEqual(["ambiguous-invoice", "ambiguous-invoice"]);
    const [group] = result.proposedCombinations;
    expect(group!.charges.map((c) => c.row.rowIndex)).toEqual([1, 2]);
    expect(group!.outcome.kind === "proposal" && group!.outcome.options.map((o) => o.charges.map((c) => c.invoices.map((i) => i.id)))).toEqual([[["a", "b"], ["d", "f"]]]);
    expect(group!.outcome.kind === "proposal" && group!.outcome.options[0]!.leftover).toEqual([]);
  });

  it("still proposes an invoice a refund fell back to: a refund doesn't use up a charge's invoice", async () => {
    // One order in three parcels (a €50.00, b €20.00, c €15.00), paid as €70.00 (a+b) and €15.00 (c).
    // Parcel b is refunded before its credit note exists, so the refund falls back to invoice b.
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€70.00" }, { date: "09.07.2026", amount: "€15.00" }, { date: "20.07.2026", amount: "€20.00", category: "Refund" }] });
    w.amazon.transactions = [tx({ day: 8, cents: 7000 }), tx({ day: 9, cents: 1500 }), tx({ day: 20, kind: "refund", cents: 2000 })];
    w.amazon.orders.set(O1, [inv(O1, "a", 5000), inv(O1, "b", 2000), inv(O1, "c", 1500)]);
    const result = await w.run({ dryRun: true });

    expect(kinds(result)).toEqual(["ambiguous-invoice"]);
    const [group] = result.proposedCombinations;
    expect(group!.outcome.kind).toBe("proposal");
    expect(group!.outcome.kind === "proposal" && group!.outcome.options.map((o) => o.charges.map((c) => c.invoices.map((i) => i.id)))).toEqual([[["a", "b"]]]);
  });

  it("has none when every charge is settled", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316)]);
    expect((await w.run()).proposedCombinations).toEqual([]);
  });
});

describe("runAmazonReceipts: items", () => {
  const items: DocumentItems = {
    items: [
      { name: "Kabel", quantity: 2, grossCents: 2222 },
      { name: "Lampe", quantity: 1, grossCents: 3333 },
    ],
    discountCents: 333,
  };
  const NOTE = "Items: Kabel x2 22.22, Lampe 33.33 (-3.33)";

  const build = (row: RowSpec = {}) => {
    const w = world({ [JULY]: [{ amount: "€52.22", ...row }] });
    w.amazon.transactions = [tx({ cents: 5222 })];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 5222, "invoice", items)]);
    return w;
  };

  it("writes the items note to an empty Details and lists the items with their discount shares", async () => {
    const w = build();
    const result = await w.run();
    expect(w.sheets.cellAt(JULY, 1, 4).text).toBe(NOTE);
    expect(result.filled[0]).toMatchObject({ note: NOTE, noteNotWritten: null });
    expect(result.filled[0]!.items).toEqual([
      { name: "Kabel", quantity: 2, grossCents: 2222, discountShareCents: 133 },
      { name: "Lampe", quantity: 1, grossCents: 3333, discountShareCents: 200 },
    ]);
  });

  it("never overwrites a filled Details, and does not report that as a note not written", async () => {
    const w = build({ details: "Gift for the office" });
    const result = await w.run();
    expect(w.sheets.cellAt(JULY, 1, 4).text).toBe("Gift for the office");
    expect(result.filled[0]).toMatchObject({ note: null, noteNotWritten: null });
    expect(result.filled[0]!.items).toHaveLength(2);
  });

  it("still reports a flag note that could not be written when the items note rides along", async () => {
    const w = world({ [JULY]: [{ details: "Gift" }] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [summaryListing(O1)]);
    w.amazon.summaries.set(O1, { ...summaryDownload(O1, 8316), items: { items: [{ name: "Lampe", quantity: 1, grossCents: 8316 }], discountCents: 0 } });
    const result = await w.run();
    expect(result.filled[0]!.noteNotWritten).toEqual({ note: "No seller invoice – Amazon order summary attached; Items: Lampe 83.16", found: "Gift" });
  });

  it("puts the items note after the flag note", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [summaryListing(O1)]);
    w.amazon.summaries.set(O1, { ...summaryDownload(O1, 8316), items: { items: [{ name: "Lampe", quantity: 1, grossCents: 8316 }], discountCents: 0 } });
    const result = await w.run();
    expect(result.filled[0]!.note).toBe("No seller invoice – Amazon order summary attached; Items: Lampe 83.16");
  });

  it("runs a document without items, as in an old recording: no items, no note", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316)]);
    const result = await w.run();
    expect(result.filled).toHaveLength(1);
    expect(result.filled[0]!.items).toBeUndefined();
    expect(result.filled[0]!.note).toBeNull();
    expect(w.sheets.cellAt(JULY, 1, 4).text).toBe("");
  });

  it("runs a document whose items could not be read (null)", async () => {
    const w = world({ [JULY]: [{}] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316, "invoice", null)]);
    const result = await w.run();
    expect(result.filled[0]!.items).toBeUndefined();
    expect(result.filled[0]!.note).toBeNull();
  });

  it("lists no items for an invoice shared by several charges, since they cannot be told apart", async () => {
    const w = world({ [JULY]: [{ date: "08.07.2026", amount: "€74.50" }, { date: "09.07.2026", amount: "€43.57" }] });
    w.amazon.transactions = [tx({ day: 8, cents: 7450 }), tx({ day: 9, cents: 4357 })];
    w.amazon.orders.set(O1, [inv(O1, "inv11807", 11_807, "invoice", items)]);
    const result = await w.run();
    expect(result.filled.map((f) => f.items)).toEqual([undefined, undefined]);
    expect(result.filled.map((f) => f.note)).toEqual([`1 invoice covers 2 charges · order ${O1}`, `1 invoice covers 2 charges · order ${O1}`]);
  });

  it("writes no items note for a Prime fee", async () => {
    const w = world({ [JULY]: [{ date: "14.07.2026", amount: "€6.20" }] });
    w.amazon.transactions = [tx({ day: 14, cents: 620, orderIds: [D01], descriptor: "AMZNPrime DE" })];
    w.amazon.summaries.set(D01, { ...summaryDownload(D01, 620), items: { items: [{ name: "Prime Membership Fee", quantity: 1, grossCents: 620 }], discountCents: 0 } });
    const result = await w.run();
    expect(result.filled[0]!.note).toBeNull();
    expect(w.sheets.cellAt(JULY, 1, 4).text).toBe("");
  });
});

describe("runAmazonReceipts on the write path (#52c step 8)", () => {
  const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
  const RUN_WHY = "Attach Amazon receipts";
  const TEST = [YEAR_FOLDER, "TEST"];

  /** The test copy with a July tab, the year's TEST folder without its month folder, and the run on the logged fakes. */
  async function onThePath(rows: RowSpec[]) {
    const amazon = new FakeAmazon();
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON, amazon });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    await fakes.sheet(FINANCE.id).addMonth(JULY, rows.map(sheetRow));
    const test = fakes.drive.addPath(TEST);
    const logged = withLog(fakes, demoContext(tool, { via: "CLI amazon-receipts", why: RUN_WHY }));
    /** A downloaded document, its PDF on the fake disk for the upload to read. */
    const pdf = (doc: LoadedDocument): LoadedDocument => {
      fakes.disk.writeFileSync(doc.localPath!, new TextEncoder().encode(`%PDF ${doc.orderId} ${doc.id}`));
      return doc;
    };
    const run = async () =>
      runAmazonReceipts(
        {
          sheets: await logged.openSheets(FINANCE),
          amazon,
          drive: await logged.openDrive(),
          merge: fakes.mergePdfs,
          log: () => {},
          keys: logged,
        },
        {
          vendorName: "Amazon",
          windowDays: 3,
          dryRun: false,
          tab: null,
          since: null,
          folderPath,
          downloads: "/demo/downloads",
          targets: { sheet: FINANCE, drive: TEST_DRIVE, production: false },
        },
      );
    /** The log's rows for the run's changes: not the run rows, nor the log made. */
    const changes = async () =>
      (await logRows(fakes, toolFolder)).filter((r) => !["run started", "run finished", "log made"].includes(r.Kind!));
    return { fakes, toolFolder, test, amazon, logged, pdf, run, changes };
  }

  it("logs the month folder it makes as its own Change, then the upload and its row's cells as one, the upload first with its ID", async () => {
    const w = await onThePath([{}]);
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [w.pdf(inv(O1, "inv1", 8316))]);

    const result = await w.run();

    expect(result.filled).toHaveLength(1);
    expect(w.logged.refused()).toEqual([]);
    const july = (await w.fakes.drive.findFolder(w.test, JULY_FOLDER))!;
    const id = w.fakes.drive.uploads[0]!.id!;
    const why = `Amazon invoice for order ${O1}`;
    const rows = await w.changes();
    expect(rows.map((r) => [r.Kind, r.Column, r.What, r.To, r["New (exact)"], r.Change, r.Why])).toEqual([
      ["folder made", "", `${JULY_FOLDER} (${july})`, `${TEST.join(" / ")} [${w.test}]`, "", `${DEMO_RUN}-1`, RUN_WHY],
      [
        "file uploaded",
        "",
        `Amazon_€83.16_08.07.2026.pdf (${id})`,
        `${[...TEST, JULY_FOLDER].join(" / ")} [${july}]`,
        "",
        `${DEMO_RUN}-2`,
        why,
      ],
      ["cell", "Receipt", "", "", `chip:${id}`, `${DEMO_RUN}-2`, why],
      ["cell", "Category", "", "", "text:House Items", `${DEMO_RUN}-2`, why],
    ]);
    expect(w.fakes.sheet(FINANCE.id).cellAt(JULY, 1, 5).chipUris).toEqual([driveFileUrl(id)]);
  });

  it("logs a shared invoice's upload and both its rows' cells as one Change", async () => {
    const w = await onThePath([
      { date: "08.07.2026", amount: "€74.50" },
      { date: "09.07.2026", amount: "€43.57" },
    ]);
    w.amazon.transactions = [tx({ day: 8, cents: 7450 }), tx({ day: 9, cents: 4357 })];
    w.amazon.orders.set(O1, [w.pdf(inv(O1, "inv11807", 11_807))]);

    const result = await w.run();

    expect(result.filled.map((f) => f.case)).toEqual(["shared-invoice", "shared-invoice"]);
    const rows = (await w.changes()).filter((r) => r.Kind !== "folder made");
    expect(rows.map((r) => [r.Kind, r.Row, r.Column])).toEqual([
      ["file uploaded", "", ""],
      ["cell", "2", "Receipt"],
      ["cell", "2", "Category"],
      ["cell", "2", "Details"],
      ["cell", "3", "Receipt"],
      ["cell", "3", "Category"],
      ["cell", "3", "Details"],
    ]);
    expect(new Set(rows.map((r) => [r.Change, r.Why].join(" | ")))).toEqual(
      new Set([`${DEMO_RUN}-2 | Amazon invoice for order ${O1}`]),
    );
  });

  it("logs a combined upload in the Change of the row it was made for", async () => {
    const w = await onThePath([{ amount: "€36.15" }]);
    w.amazon.transactions = [tx({ cents: 3615 })];
    w.amazon.orders.set(O1, [w.pdf(inv(O1, "invB", 2615)), w.pdf(inv(O1, "invA", 1000))]);

    const result = await w.run();

    expect(result.filled[0]).toMatchObject({ case: "combined", fileStatus: "uploaded" });
    const rows = (await w.changes()).filter((r) => r.Kind !== "folder made");
    expect(rows.map((r) => [r.Kind, r.Column, r.Change, r.Why])).toEqual([
      ["file uploaded", "", `${DEMO_RUN}-2`, `Amazon invoices combined for order ${O1}`],
      ["cell", "Receipt", `${DEMO_RUN}-2`, `Amazon invoices combined for order ${O1}`],
      ["cell", "Category", `${DEMO_RUN}-2`, `Amazon invoices combined for order ${O1}`],
    ]);
  });

  it("logs only the row's cells when the file is already in Drive, with the document's Why", async () => {
    const w = await onThePath([{}]);
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [w.pdf(inv(O1, "inv1", 8316))]);
    const folder = w.fakes.drive.addPath(folderPath(2026, 7));
    const earlier = w.fakes.drive.addFile(folder, "Amazon_€83.16_08.07.2026.pdf", { amazonDocKey: amazonDocKey(O1, "inv1") });

    const result = await w.run();

    expect(result.filled[0]).toMatchObject({ fileStatus: "reused" });
    expect(w.fakes.drive.uploads).toEqual([]);
    const rows = await w.changes();
    expect(rows.map((r) => [r.Kind, r.Column, r["New (exact)"], r.Change, r.Why])).toEqual([
      ["cell", "Receipt", `chip:${earlier.id}`, `${DEMO_RUN}-1`, `Amazon invoice for order ${O1}`],
      ["cell", "Category", "text:House Items", `${DEMO_RUN}-1`, `Amazon invoice for order ${O1}`],
    ]);
  });

  it("uploads and writes nothing when the log can't be appended to, and the row needs you", async () => {
    const w = await onThePath([{}]);
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [w.pdf(inv(O1, "inv1", 8316))]);
    await w.logged.start();
    w.fakes.sheet((await w.fakes.drive.findSpreadsheet(w.toolFolder, "Log 2026"))!).throwOnBatch = new Error(
      "Sheets is down",
    );

    const result = await w.run();

    expect(w.fakes.drive.uploads).toEqual([]);
    expect(result.filled).toEqual([]);
    expect(result.needsYou.map((n) => [n.kind, n.kind === "error" ? n.message : ""])).toEqual([
      ["error", "Drive upload failed: Sheets is down"],
    ]);
    expect(w.fakes.sheet(FINANCE.id).cellAt(JULY, 1, 5).chipUris).toEqual([]);
  });
});

describe("amazonSummaryLine", () => {
  it("gives the counts in words, Would fill on a dry run", async () => {
    const w = world({ [JULY]: [{}, { date: "08.06.2026" }] });
    w.amazon.transactions = [tx()];
    w.amazon.orders.set(O1, [inv(O1, "inv1", 8316)]);
    expect(amazonSummaryLine(await w.run({ dryRun: true }))).toBe("Would fill 1 row; 1 need you; 0 problems");
    expect(amazonSummaryLine(await w.run())).toBe("Filled 1 row; 1 need you; 0 problems");
  });
});

describe("amazonChangeWhy", () => {
  it("names the document and its order in plain words", () => {
    expect(amazonChangeWhy(inv(O1, "inv1", 100))).toBe(`Amazon invoice for order ${O1}`);
    expect(amazonChangeWhy(inv(O1, "cn1", 100, "credit-note"))).toBe(`Amazon credit note for order ${O1}`);
    expect(amazonChangeWhy(summaryDownload(D01, 620))).toBe(`Amazon order summary for order ${D01}`);
    expect(amazonChangeWhy({ ...inv(O1, "combined-0123456789abcdef", 3615) })).toBe(
      `Amazon invoices combined for order ${O1}`,
    );
  });
});
