// The sandbox's demo data generator (docs/sandbox.md, Demo data). Its outputs go through the real parsers
// and matchers here, so each planted case is proved to be in the shape that triggers it. The whole run is
// S1-6's. Synthetic data only.

import { describe, expect, it, vi } from "vitest";
import { demoFiles } from "../src/sandbox/demo-data/files";
import { generateDemoData } from "../src/sandbox/demo-data/generate";
import { loadGmail, loadSheet, memoryReplayFs } from "../src/sandbox/demo-data/load";
import { FakeDrive } from "../src/sandbox/fakes/drive";
import { FakeGmail } from "../src/sandbox/fakes/gmail";
import { FakeMerge } from "../src/sandbox/fakes/merge";
import { readDocumentTotal } from "../src/tools/amazon-receipts/invoices/parse";
import { RECORDING_VERSION, replayPort } from "../src/tools/amazon-receipts/replay-port";
import { runAmazonReceipts } from "../src/tools/amazon-receipts/run";
import { documentsOf, inboxName, parseMessage } from "../src/tools/receipts-inbox/email";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/sandbox/demo-data/sheet";
import { LEDGER_HEADER as REAL_LEDGER_HEADER, readLedger } from "../src/tools/import-bank-statement/ledger";
import { FakeSheets } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { tryParseDate } from "../src/shared/dates";
import { tryParseMoney } from "../src/shared/money";
import { pdfTextPages } from "../src/shared/pdf-text";
import { parseMonthTab } from "../src/shared/tabs";
import { runImport } from "../src/tools/import-bank-statement/run";
import { runFillCategories } from "../src/tools/fill-categories/run";
import { autoFile, type AutoFileReceipt } from "../src/tools/receipts-inbox/auto-file";
import type { ReceiptDecision } from "../src/tools/receipts-inbox/match";
import { validateManifest } from "../src/tools/receipts-inbox/manifest";
import { markNoReceipt } from "../src/tools/receipts-inbox/no-receipt";
import { planCashBalance } from "../src/tools/cash-balance/balance";
import { readInboxRows } from "../src/tools/receipts-inbox/rows";
import { extractText } from "unpdf";
import { createHash } from "node:crypto";
import { TEST_PROGRAM } from "./helpers/program";

const SEEDS = [1, 2, 3, 42, 2026];
const SANDBOX: SpreadsheetTarget = { id: "sandbox", isProduction: false, label: "sandbox sheet" };

type Demo = Awaited<ReturnType<typeof generateDemoData>>;

/** The starting sheet with the generated CSV imported through the real runImport. */
async function imported(data: Demo) {
  const sheets = new FakeSheets();
  await loadSheet(sheets, data.sheet);
  const result = await runImport(
    { sheets, log: () => {} },
    {
      fileName: data.bank.fileName,
      text: data.bank.text,
      aliases: data.aliases,
      program: { ...TEST_PROGRAM, vendorName: data.config.vendorName },
      start: null,
      dryRun: false,
      target: SANDBOX,
      now: new Date(data.config.now),
    },
  );
  return { sheets, result };
}

describe("the starting sheet's hand-written ledger", () => {
  it("has the labels and header the import's own ledger module reads", async () => {
    expect(LEDGER_HEADER).toEqual([...REAL_LEDGER_HEADER]);
    const data = await generateDemoData({ seed: 1 });
    const ledger = readLedger(data.sheet.tabs.find((t) => t.title === LEDGER_TAB)!.grid);
    expect(ledger).toEqual({ exists: true, start: { year: 2026, month: 9, day: 1 }, accountTail: "0042", rows: [] });
  });
});

describe.each(SEEDS)("seed %i: the bank CSV", (seed) => {
  it("goes through the real bank import into the starting sheet with no problem or review item, and one new vendor", async () => {
    const data = await generateDemoData({ seed });
    const { sheets, result } = await imported(data);

    expect(result.fatal).toBeNull();
    expect(result.problems).toEqual([]);
    expect(result.review).toEqual([]);
    // The exchange desk no rule covers.
    const withoutRule = planted(data, "exchange-without-rule").bank[0]!;
    expect(result.newVendors.map((v) => v.counterparty)).toEqual([withoutRule.vendor]);
    expect(result.written).toBe(true);
    expect(result.formatLabel).toBe("Commerzbank CSV");
    expect(result.imported.length).toBeGreaterThan(20);
    expect(result.skipped.pending).toHaveLength(1);
    expect(sheets.titles()).toEqual(["(9) September 2026", "(10) October 2026", "Template", "Import ledger", "Cash"]);
  });
});

describe.each(SEEDS)("seed %i: the currency exchanges (#420)", (seed) => {
  it("plants money out with a vendor rule, which the import fills, and money in with none, which it leaves blank", async () => {
    const data = await generateDemoData({ seed });
    const { result } = await imported(data);
    const [withRule, withoutRule] = ["exchange-with-rule", "exchange-without-rule"].map(
      (id) => planted(data, id).bank[0]!,
    );
    expect(result.exchanges).toMatchObject([
      { vendor: withRule!.vendor, amountCents: -18500, category: "Travel", rule: "alias" },
      { vendor: withoutRule!.vendor, amountCents: 6350, category: "", rule: "—" },
    ]);
    expect(result.exchanges.map((r) => r.details)).toEqual([
      "Currency exchange: 200.00 USD",
      "Currency exchange: 70.00 USD",
    ]);
  });
});

describe.each(SEEDS)("seed %i: a Category fill-categories fills (#173)", (seed) => {
  it("leaves the planted row's Category empty after the import, and fill-categories fills it from the vendor's alias", async () => {
    const data = await generateDemoData({ seed });
    const { sheets } = await imported(data);
    const b = planted(data, "category-filled").bank[0]!;

    const categories = await runFillCategories(
      { openSheets: async () => sheets, log: () => {} },
      {
        fileName: data.bank.fileName,
        text: data.bank.text,
        aliases: data.aliases,
        vendorName: data.config.vendorName,
        maxDays: 5,
        dryRun: true,
        sheetLabel: "sandbox sheet",
        today: "2026-11-02",
      },
    );
    const i = categories.empty.findIndex(
      (r) => r.dateText === b.date && r.vendor === b.vendor && r.amountText === b.amount,
    );
    expect(i).toBeGreaterThanOrEqual(0);
    const decision = categories.decisions[i]!;
    expect(decision.status).toBe("fill");
    expect(decision.status === "fill" && decision.source).toBe("vendor name");
    expect(decision.booking).not.toBeNull();
    // The only fill: every other empty row still needs a person.
    expect(categories.decisions.filter((d) => d.status === "fill")).toHaveLength(1);
  });
});

const md5 = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");
const planted = (data: Demo, id: string) => {
  const found = data.planted.find((p) => p.id === id);
  if (!found) throw new Error(`No planted case ${id}`);
  return found;
};

/** Every readable document, placed by the real auto-file rule on the imported sheet and its ledger, as `file` does. */
async function decisions(data: Demo): Promise<Map<string, ReceiptDecision>> {
  const { sheets } = await imported(data);
  const rows = [];
  for (const tab of (await sheets.listTabs()).filter((t) => parseMonthTab(t.title))) {
    rows.push(
      ...readInboxRows(tab.title, await sheets.readCells(tab.title), data.config.vendorName, { forTargets: true }),
    );
  }
  const receipts: AutoFileReceipt[] = data.documents.flatMap((d) => {
    if ("unreadable" in d.reading || d.duplicateOf !== undefined) return [];
    const r = d.reading;
    return [
      {
        id: d.name,
        name: d.name,
        vendor: r.vendor,
        amountCents: tryParseMoney(r.amount)!,
        date: tryParseDate(r.date)!,
        kind: r.kind,
        target: null,
        personal: r.card !== undefined && data.config.personalCards.includes(r.card),
        paidBy: r.paidBy,
      },
    ];
  });
  const ledger = readLedger(await sheets.readCells(LEDGER_TAB)).rows;
  const decided = autoFile(receipts, rows, data.aliases, { ledger, undone: new Set() });
  return new Map(decided.map((d) => [d.receipt.id, d]));
}

describe.each(SEEDS)("seed %i: the receipts", (seed) => {
  it("each document's intended reading passes the manifest's own checks, and each file's md5 is its bytes'", async () => {
    const data = await generateDemoData({ seed });
    const files = new Map([...data.scans, ...data.records].map((f) => [f.name, f]));
    for (const f of files.values()) expect(md5(f.bytes)).toBe(f.md5);

    const entries = data.documents.map((d) => ({
      fileId: d.name,
      driveName: d.name,
      md5: files.get(d.name)?.md5 ?? "not-pulled-yet",
      localPath: d.name,
      status: "new",
      read: d.reading,
      ...(d.duplicateOf ? { duplicateOf: d.duplicateOf } : {}),
    }));
    expect(() => validateManifest({ entries })).not.toThrow();
    expect(new Set(data.documents.map((d) => d.name)).size).toBe(data.documents.length);
  });

  it("every readable document outside the planted cases matches exactly one row, and no row takes two", async () => {
    const data = await generateDemoData({ seed });
    const decided = await decisions(data);
    const plantedNames = new Set(data.planted.flatMap((p) => p.documents));
    const ordinary = [...decided.values()].filter((d) => !plantedNames.has(d.receipt.id));
    expect(ordinary.length).toBeGreaterThanOrEqual(10);
    expect(ordinary.filter((d) => d.status !== "matched")).toEqual([]);
    const rows = ordinary.flatMap((d) => (d.status === "matched" ? [`${d.row.tab}/${d.row.rowIndex}`] : []));
    expect(new Set(rows).size).toBe(rows.length);
  });

  it("plants an ambiguous match: one receipt, two rows of its vendor and amount in its window, bought on one day", async () => {
    const data = await generateDemoData({ seed });
    const [name] = planted(data, "ambiguous-match").documents;
    const d = (await decisions(data)).get(name!)!;
    expect(d.status).toBe("needs-you");
    expect(d.status === "needs-you" && d.reason).toBe("ambiguous");
    expect(d.status === "needs-you" && d.candidates).toHaveLength(2);
  });

  it("plants a tie the bank's purchase date breaks: the receipt files on the row bought on its date (#61)", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "purchase-date-tie");
    const d = (await decisions(data)).get(c.documents[0]!)!;
    expect(d).toMatchObject({ status: "matched", how: "purchase-date" });
    expect(d.status === "matched" && d.row.date).toEqual(tryParseDate(c.bank[0]!.date));
    expect(c.bank).toHaveLength(2);
    expect(c.bank[0]!.amount).toBe(c.bank[1]!.amount);
  });

  it("plants twin receipts: two receipts and two rows of one vendor, amount and day, filed one to one (#61)", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "twin-receipts");
    expect(c.documents).toHaveLength(2);
    expect(c.bank).toHaveLength(2);
    expect(new Set(c.bank.map((b) => `${b.vendor}|${b.amount}`)).size).toBe(1);
    const decided = await decisions(data);
    const ds = c.documents.map((name) => decided.get(name)!);
    expect(ds).toMatchObject([
      { status: "matched", how: "twin" },
      { status: "matched", how: "twin" },
    ]);
    const rows = ds.map((d) => (d.status === "matched" ? `${d.row.tab}/${d.row.rowIndex}` : ""));
    expect(new Set(rows).size).toBe(2);
  });

  it("plants a receipt paid by transfer whose one row of its amount is another vendor's (#61)", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "transfer-vendor-disagrees");
    const doc = data.documents.find((d) => d.name === c.documents[0]);
    expect(doc?.reading).toMatchObject({ paidBy: "transfer", kind: "receipt" });
    expect(c.bank).toHaveLength(1);
    const d = (await decisions(data)).get(c.documents[0]!)!;
    expect(d).toMatchObject({ status: "needs-you", reason: "vendor-disagrees" });
    expect(d.status === "needs-you" && d.candidates.map((r) => r.vendor)).toEqual([c.bank[0]!.vendor]);
  });

  it("plants a receipt waiting for its bank row, which the CSV holds as pending", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "waiting-receipt");
    expect((await decisions(data)).get(c.documents[0]!)!.status).toBe("waiting");
    expect(c.bank).toEqual([expect.objectContaining({ pending: true })]);
    const { result } = await imported(data);
    expect(result.skipped.pending.map((p) => -p.amountCents)).toEqual([tryParseMoney(c.bank[0]!.amount)]);
  });

  it("plants a receipt paid with a personal card, which the matcher leaves out", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "personal-card");
    expect((await decisions(data)).get(c.documents[0]!)!.status).toBe("personal");
    expect(c.bank).toEqual([]);
  });

  it("plants a duplicate scan: the same bytes as a scan it is marked a copy of", async () => {
    const data = await generateDemoData({ seed });
    const [kept, copy] = planted(data, "duplicate-scan").documents;
    const scan = (name: string) => data.scans.find((s) => s.name === name)!;
    expect(scan(copy!).md5).toBe(scan(kept!).md5);
    expect(data.documents.find((d) => d.name === copy)!.duplicateOf).toBe(kept);
    expect((await decisions(data)).get(kept!)!.status).toBe("matched");
  });

  it("plants unreadable scans, the only ones there are, each of a payment on the sheet with no receipt", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "unreadable-scan");
    expect(c.documents.length).toBeGreaterThanOrEqual(2);
    expect(data.documents.filter((d) => "unreadable" in d.reading).map((d) => d.name)).toEqual(c.documents);
    for (const name of c.documents) {
      expect(data.scans.map((s) => s.name)).toContain(name);
      expect(data.documents.find((d) => d.name === name)!.reading).toEqual({ unreadable: expect.any(String) });
    }

    expect(c.bank).toHaveLength(c.documents.length);
    const { sheets } = await imported(data);
    const rows = [];
    for (const tab of (await sheets.listTabs()).filter((t) => parseMonthTab(t.title))) {
      rows.push(...readInboxRows(tab.title, await sheets.readCells(tab.title), data.config.vendorName));
    }
    for (const b of c.bank) {
      expect(rows).toContainEqual(
        expect.objectContaining({ dateText: b.date, vendor: b.vendor, amountText: b.amount, hasReceipt: false }),
      );
    }
    // No readable document is filed on an unreadable scan's row.
    const taken = new Set(
      [...(await decisions(data)).values()].flatMap((d) =>
        d.status === "matched" ? [Math.abs(d.row.amountCents)] : [],
      ),
    );
    for (const b of c.bank) expect(taken.has(Math.abs(tryParseMoney(b.amount)!))).toBe(false);
  });

  it("plants a cash payment with a labelled record, which never files by itself (#61)", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "cash-payment-record");
    const record = data.records.find((r) => r.name === c.documents[0])!;
    const doc = data.documents.find((d) => d.name === record.name)!;
    expect(doc.reading).toEqual(expect.objectContaining({ paidBy: "cash", kind: "receipt" }));
    expect((await decisions(data)).get(record.name)!.status).toBe("cash");
    const { text } = await extractText(new Uint8Array(record.bytes), { mergePages: true });
    expect(text).toContain("Prepared by Demo Program GmbH");
    // The sentence may go on over the end of a line.
    expect(text.replace(/\s+/g, " ")).toContain("This is not a document issued by the vendor.");
  });

  it("draws the unreadable scans with no text of their own, and every other document with some", async () => {
    const data = await generateDemoData({ seed });
    const faint = planted(data, "unreadable-scan").documents;
    for (const { name, bytes } of [...data.scans, ...data.records]) {
      const pages = (await pdfTextPages(bytes))!;
      if (faint.includes(name)) expect([name, pages]).toEqual([name, [""]]);
      else expect([name, pages.length > 0 && pages.every((page) => page.trim() !== "")]).toEqual([name, true]);
    }
  });

  it("plants free reading's cases: whole euros, one amount at two vendors, another vendor's row, and an IBAN", async () => {
    const data = await generateDemoData({ seed });
    const { sheets } = await imported(data);
    const cells = (await sheets.readCells("(10) October 2026")).map((r) => r.map((c) => c.text));
    const text = async (id: string): Promise<string> => {
      const name = planted(data, id).documents[0]!;
      return (await pdfTextPages(data.scans.find((s) => s.name === name)!.bytes))!.join("\n");
    };
    expect(await text("whole-euro-total")).toMatch(/SUMME EUR\s+48,-/);
    const [own, other] = planted(data, "same-amount-two-vendors").bank;
    expect([own!.date, own!.amount]).toEqual([other!.date, other!.amount]);
    expect(await text("same-amount-two-vendors")).toContain(own!.vendor);
    const misfit = planted(data, "vendor-not-the-rows").bank[0]!;
    expect(await text("vendor-not-the-rows")).not.toContain(misfit.vendor);
    expect(cells.filter((r) => r.includes(misfit.amount)).map((r) => r.includes(misfit.vendor))).toEqual([true]);
    expect(await text("invoice-with-iban")).toContain("IBAN DE00");

    // They are the month's last rows, so they move no other.
    const rows = ["whole-euro-total", "same-amount-two-vendors", "vendor-not-the-rows", "invoice-with-iban"]
      .flatMap((id) => planted(data, id).bank)
      .map((b) => cells.findIndex((r) => r.includes(b.date) && r.includes(b.vendor) && r.includes(b.amount)));
    const last = cells.findLastIndex((r) => r.some((c) => c !== ""));
    expect(rows).toEqual([last - 4, last - 3, last - 2, last - 1, last]);
  });

  it("puts a batch scan beside the inbox whose pages are documents of their own", async () => {
    const data = await generateDemoData({ seed });
    const batch = data.scans.filter((s) => s.folder === "inbox-parent");
    expect(batch).toHaveLength(1);
    const pages = data.documents.filter((d) => d.source === "batch-page");
    expect(pages.map((p) => p.name)).toEqual([
      "Scan 2026-10-30-1.pdf",
      "Scan 2026-10-30-2.pdf",
      "Scan 2026-10-30-3.pdf",
    ]);
    const { totalPages } = await extractText(new Uint8Array(batch[0]!.bytes), { mergePages: true });
    expect(totalPages).toBe(3);
  });
});

describe.each(SEEDS)("seed %i: Gmail", (seed) => {
  it("loads into the fake Gmail, where the inbox's email parsing finds a PDF attachment and an email to print", async () => {
    const data = await generateDemoData({ seed });
    const gmail = new FakeGmail();
    loadGmail(gmail, data.gmail);

    const labelId = await gmail.labelId(data.config.gmailLabel);
    const ids = await gmail.listMessageIds({ labelId: labelId! });
    expect(ids).toEqual(data.gmail.messages.map((m) => m.id));

    const kinds: string[] = [];
    for (const id of ids) {
      const message = parseMessage(id, await gmail.getMessage(id));
      for (const doc of documentsOf(message)) {
        kinds.push(doc.kind);
        const listed = data.documents.find((d) => d.email?.messageId === id && d.email.part === doc.part);
        expect(listed).toEqual(expect.objectContaining({ source: "email", name: inboxName(message, doc) }));
        if (doc.kind === "attachment") {
          const bytes = await gmail.getAttachment(id, doc.attachmentId);
          const generated = data.gmail.messages.find((m) => m.id === id)!.attachments[doc.attachmentId]!;
          expect(Buffer.compare(bytes, Buffer.from(generated))).toBe(0);
          expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
        }
      }
    }
    expect(kinds.sort()).toEqual(["attachment", "body"]);
  });
});

const RECORDING = "/sandbox/amazon-recording";

/** The real Amazon run over the imported sheet, with the generated recording behind the real replay port. */
async function amazonRun(data: Demo) {
  const { sheets } = await imported(data);
  const fs = memoryReplayFs(RECORDING, data.amazon.files);
  const drive = new FakeDrive();
  const merge = new FakeMerge();
  const result = await runAmazonReceipts(
    { sheets, amazon: replayPort(RECORDING, fs), drive, merge: merge.merge, log: () => {} },
    {
      vendorName: data.config.vendorName,
      windowDays: data.config.matchWindowDays,
      dryRun: false,
      tab: null,
      since: null,
      folderPath: (year, month) => [`${year}`, `${month}`],
      downloads: "/sandbox/amazon",
      targets: {
        sheet: SANDBOX,
        drive: { testFolder: "Sandbox", isProduction: false, label: "sandbox folder" },
        production: false,
      },
    },
  );
  return { result, merge, fs };
}

describe.each(SEEDS)("seed %i: the Amazon recording", (seed) => {
  it("is replay format version 1, and every recorded document's file is there with the md5 the recording gives", async () => {
    const data = await generateDemoData({ seed });
    const names = Object.keys(data.amazon.files);
    expect(names.filter((n) => n.startsWith("transactions-"))).toHaveLength(1);
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      const json = JSON.parse(new TextDecoder().decode(data.amazon.files[name])) as {
        version: number;
        documents?: { file: string; md5: string }[];
      };
      expect(json.version).toBe(RECORDING_VERSION);
      for (const doc of json.documents ?? []) expect(md5(data.amazon.files[doc.file]!)).toBe(doc.md5);
    }
  });

  it("fills every Amazon row through the real run and replay port but the planted proposals', which need a person", async () => {
    const data = await generateDemoData({ seed });
    const { result } = await amazonRun(data);
    expect(result.fatal).toBeNull();
    expect(result.problems).toEqual([]);
    expect(result.needsYou.map((n) => [n.kind, n.row.dateText, n.row.amountText])).toEqual(
      ["invoice-proposal", "invoice-proposal-two-ways"].flatMap((id) =>
        planted(data, id).bank.map((b) => ["ambiguous-invoice", b.date, b.amount]),
      ),
    );
    expect(result.filled.length).toBe(5);
  });

  it("plants one charge with one fitting pair, an invoice left over and one that can't be read", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "invoice-proposal");
    const { result } = await amazonRun(data);
    const group = result.proposedCombinations.find((g) => g.orderIds.includes(c.amazonOrders[0]!))!;
    const { outcome } = group;
    if (outcome.kind !== "proposal") throw new Error(outcome.kind);
    expect(group.charges.map((x) => x.row.amountText)).toEqual(c.bank.map((b) => b.amount));
    expect(outcome.options).toHaveLength(1);
    expect(outcome.options[0]!.charges[0]!.invoices).toHaveLength(2);
    expect(outcome.options[0]!.leftover).toHaveLength(1);
    expect(group.unreadable).toHaveLength(1);
  });

  it("plants two charges of one order that split two ways", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "invoice-proposal-two-ways");
    const { result } = await amazonRun(data);
    const group = result.proposedCombinations.find((g) => g.orderIds.includes(c.amazonOrders[0]!))!;
    const { outcome } = group;
    if (outcome.kind !== "proposal") throw new Error(outcome.kind);
    expect(group.charges.map((x) => x.row.amountText)).toEqual(c.bank.map((b) => b.amount));
    expect(outcome.options.map((o) => o.charges.map((x) => x.invoices.length))).toEqual([
      [2, 3],
      [2, 3],
    ]);
    expect(outcome.options.every((o) => o.leftover.length === 0)).toBe(true);
  });

  it("plants invoices that combine to one charge", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "combined-invoices");
    const { result, merge } = await amazonRun(data);
    const filled = result.filled.find((f) => f.orderId === c.amazonOrders[0]);
    expect(filled?.case).toBe("combined");
    expect(merge.calls).toHaveLength(1);
    expect(merge.calls[0]!.paths).toHaveLength(2);
  });

  it("plants a discount split over the items of one invoice", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "discount-split");
    const { result } = await amazonRun(data);
    const filled = result.filled.find((f) => f.orderId === c.amazonOrders[0])!;
    const items = filled.items!;
    expect(items.length).toBeGreaterThan(1);
    const discount = items.reduce((s, i) => s + i.discountShareCents, 0);
    expect(discount).toBeGreaterThan(0);
    expect(items.every((i) => i.discountShareCents > 0)).toBe(true);
    expect(items.reduce((s, i) => s + i.grossCents, 0) - discount).toBe(tryParseMoney(c.bank[0]!.amount));
  });

  it("plants a refund: a bank credit the import calls refund, filled with the order's credit note", async () => {
    const data = await generateDemoData({ seed });
    const c = planted(data, "refund");
    const { result } = await amazonRun(data);
    const filled = result.filled.find((f) => f.orderId === c.amazonOrders[0] && f.case === "refund");
    expect(filled?.row.category).toBe("refund");
    expect(c.bank).toHaveLength(1);
    expect(filled?.row.amountCents).toBe(tryParseMoney(c.bank[0]!.amount));
    expect(filled?.file.name).toMatch(/^Amazon_€/);
  });

  it.each(["./sandbox-out/amazon-recording", "sandbox-out/amazon-recording/", "/tmp/sandbox-out//amazon-recording"])(
    "replays the transactions from a recording folder given as %s, as the real file system would",
    async (dir) => {
      const data = await generateDemoData({ seed });
      const port = replayPort(dir, memoryReplayFs(dir, data.amazon.files));
      expect(await port.collectTransactions({ year: 2026, month: 8, day: 1 })).toHaveLength(8);
    },
  );

  it("gives each invoice PDF the total the recording says was read off it", async () => {
    const data = await generateDemoData({ seed });
    for (const [name, bytes] of Object.entries(data.amazon.files).filter(([n]) => n.startsWith("orders-"))) {
      const { documents } = JSON.parse(new TextDecoder().decode(bytes)) as {
        documents: { file: string; kind: string; totalCents: number | null }[];
      };
      for (const doc of documents) {
        expect([name, await readDocumentTotal(data.amazon.files[doc.file]!)]).toEqual([name, doc.totalCents]);
      }
    }
  });
});

describe.each(SEEDS)("seed %i: the rows that need no receipt, and the cash book", (seed) => {
  it("plants bank fees and a cash withdrawal, which mark-no-receipt marks N/A", async () => {
    const data = await generateDemoData({ seed });
    const { sheets } = await imported(data);
    const marks = await markNoReceipt(sheets, { dryRun: true });
    const reasons = { "bank-fee": "bank fee", "cash-withdrawal": "cash withdrawal" } as const;
    for (const [id, reason] of Object.entries(reasons)) {
      const c = planted(data, id);
      expect(c.bank.length).toBeGreaterThan(0);
      for (const b of c.bank) {
        expect(marks).toContainEqual(
          expect.objectContaining({ dateText: b.date, vendor: b.vendor, amountText: b.amount, reason }),
        );
      }
    }
  });

  it("has a cash book cash-balance pairs with the withdrawal, and with the waiting record nothing is unaccounted", async () => {
    const data = await generateDemoData({ seed });
    const { sheets } = await imported(data);
    const monthTabs = [];
    for (const tab of (await sheets.listTabs()).filter((t) => parseMonthTab(t.title))) {
      monthTabs.push({ title: tab.title, cells: await sheets.readCells(tab.title) });
    }
    const manifest = data.documents.map((d) => ({
      fileId: d.name,
      driveName: d.name,
      md5: "-",
      localPath: d.name,
      status: "new" as const,
      read: d.reading,
    }));
    const balance = planCashBalance({ cashCells: await sheets.readCells("Cash"), monthTabs, manifest });

    const record = planted(data, "cash-payment-record").documents[0]!;
    const recordReading = data.documents.find((d) => d.name === record)!.reading;
    expect(balance.missingOnCashTab).toEqual([]);
    expect(balance.missingOnMonthTabs).toEqual([]);
    expect(balance.balanceMismatches).toEqual([]);
    expect(balance.skippedTabs).toEqual([]);
    const withdrawn = ["cash-withdrawal", "cash-carry-over"].map((id) =>
      tryParseMoney(planted(data, id).bank[0]!.amount)!,
    );
    expect(balance.totals.withdrawnCents).toBe(withdrawn[0]! + withdrawn[1]!);
    expect(balance.totals.waitingCents).toBe("amount" in recordReading ? tryParseMoney(recordReading.amount) : null);
    expect(balance.totals.unaccountedCents).toBe(0);
  });

  it("plants cash withdrawn at September's end and spent on both sides of it, with a Cash line for each (#65a)", async () => {
    const data = await generateDemoData({ seed });
    const { sheets } = await imported(data);
    const c = planted(data, "cash-carry-over");
    const withdrawal = c.bank[0]!;
    const cash = (await sheets.readCells("Cash")).map((r) => [r[0]!.text, r[2]!.text, r[3]!.text, r[4]!.text]);
    const after = cash.slice(cash.findIndex((r) => r[0] === withdrawal.date && r[2] === "CASH WITHDRAW"));

    expect(withdrawal.date).toMatch(/^(2[5-9]|30)\.09\.2026$/);
    expect(after).toHaveLength(3);
    expect(after[0]![1]).toBe(withdrawal.amount);
    const [first, second] = after.slice(1).map((r) => ({ date: tryParseDate(r[0]!)!, cents: tryParseMoney(r[1]!)! }));
    expect(after.slice(1).every((r) => r[3]!.startsWith("CASH PAYMENT"))).toBe(true);
    expect([first!.date.month, second!.date.month]).toEqual([9, 10]);
    expect(first!.cents + second!.cents).toBe(tryParseMoney(withdrawal.amount));
  });
});

describe("the planted cases", () => {
  it("are every case docs/sandbox.md lists, once each, and each names what it plants", async () => {
    const data = await generateDemoData({ seed: 7 });
    expect(data.planted.map((p) => p.id).sort()).toEqual(
      [
        "ambiguous-match",
        "purchase-date-tie",
        "twin-receipts",
        "transfer-vendor-disagrees",
        "waiting-receipt",
        "personal-card",
        "duplicate-scan",
        "unreadable-scan",
        "combined-invoices",
        "discount-split",
        "refund",
        "bank-fee",
        "cash-withdrawal",
        "cash-payment-record",
        "cash-carry-over",
        "recent-no-receipt",
        "no-category",
        "category-filled",
        "exchange-with-rule",
        "exchange-without-rule",
        "whole-euro-total",
        "same-amount-two-vendors",
        "vendor-not-the-rows",
        "invoice-with-iban",
        "invoice-proposal",
        "invoice-proposal-two-ways",
      ].sort(),
    );
    const names = new Set(data.documents.map((d) => d.name));
    for (const p of data.planted) {
      expect(p.bank.length + p.documents.length + p.amazonOrders.length).toBeGreaterThan(0);
      for (const name of p.documents) expect(names.has(name)).toBe(true);
    }
  });
});

describe("determinism", () => {
  it("gives byte-identical files for the same seed, whatever the clock and Math.random say", async () => {
    /** Generates with the clock and Math.random set, so neither can leak into the bytes unseen. */
    const at = async (iso: string, random: number) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(iso));
      const spy = vi.spyOn(Math, "random").mockReturnValue(random);
      try {
        return demoFiles(await generateDemoData({ seed: 5 }));
      } finally {
        spy.mockRestore();
        vi.useRealTimers();
      }
    };
    const a = await at("2030-01-01T00:00:00.000Z", 0.1);
    const b = await at("2031-06-15T13:45:12.000Z", 0.9);
    expect(Object.keys(a)).toEqual(Object.keys(b));
    for (const name of Object.keys(a)) expect([name, Buffer.compare(a[name]!, b[name]!)]).toEqual([name, 0]);
  });

  it("gives different files for different seeds", async () => {
    const [a, b] = [demoFiles(await generateDemoData({ seed: 5 })), demoFiles(await generateDemoData({ seed: 6 }))];
    const differ = Object.keys(a).filter((name) => !b[name] || Buffer.compare(a[name]!, b[name]!) !== 0);
    expect(differ).toContain("bank/DE00000000000000000042_EUR_02-11-2026_0900.csv");
    expect(differ.some((name) => name.startsWith("scans/"))).toBe(true);
  });

  it("lists every input as a file: the CSV, the aliases, the sheet, the scans, the record, the emails and the recording", async () => {
    const files = Object.keys(demoFiles(await generateDemoData({ seed: 5 })));
    for (const prefix of [
      "bank/",
      "aliases.json",
      "sheet.json",
      "scans/inbox/",
      "scans/inbox-parent/",
      "records/",
      "gmail/messages.json",
      "gmail/attachments/",
      "amazon-recording/transactions-",
      "amazon-recording/documents/",
      "documents.json",
      "planted.json",
      "demo-config.json",
    ]) {
      expect([prefix, files.some((f) => f.startsWith(prefix))]).toEqual([prefix, true]);
    }
  });

  it("refuses a seed that isn't a whole number from 0", async () => {
    await expect(generateDemoData({ seed: -1 })).rejects.toThrow(/seed/);
    await expect(generateDemoData({ seed: 1.5 })).rejects.toThrow(/seed/);
  });
});

/** Everything a person or a report could read: every text file, every PDF's text and every email's text. */
async function readableTexts(data: Demo): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (const [name, bytes] of Object.entries(demoFiles(data))) {
    if (name.endsWith(".pdf")) texts.set(name, (await extractText(new Uint8Array(bytes), { mergePages: true })).text);
    else if (name !== "gmail/messages.json") texts.set(name, new TextDecoder().decode(bytes));
  }
  for (const m of data.gmail.messages) {
    const message = parseMessage(m.id, m.payload);
    texts.set(
      `email ${m.id}`,
      [message.from, message.to, message.subject, message.dateText, message.html ?? "", message.text ?? ""].join("\n"),
    );
  }
  return texts;
}

describe.each(SEEDS)("seed %i: bank identifiers", (seed) => {
  it("has no IBAN but the DE00 one, and no long run of digits outside it", async () => {
    const texts = await readableTexts(await generateDemoData({ seed }));
    const ibans = new Set<string>();
    for (const [name, text] of texts) {
      for (const [iban] of text.matchAll(/[A-Z]{2}\d{2}[A-Z0-9]{11,30}/g)) {
        expect([name, iban.slice(0, 4)]).toEqual([name, "DE00"]);
        ibans.add(iban);
      }
      // The recording's JSON holds md5 checksums, which are hex, not identifiers.
      if (name.startsWith("amazon-recording/") && name.endsWith(".json")) continue;
      const digits = text.replaceAll("DE00000000000000000042", "").match(/\d{8,}/g) ?? [];
      expect([name, digits]).toEqual([name, []]);
    }
    expect([...ibans]).toEqual(["DE00000000000000000042"]);
  });
});
