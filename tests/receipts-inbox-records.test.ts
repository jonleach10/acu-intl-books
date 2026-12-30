// A Missing Receipt Form made and filed in one click (records.ts) on the fakes, through the write path and the log, with
// undos the app's own code makes: what it writes and refuses, what a write that fails half way leaves, and that the command
// line's form is written the same. A made-up blank form and signature. Synthetic data only.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { parseDate } from "../src/shared/dates";
import { parseBankLineKey } from "../src/shared/items/key";
import { type FoundItem, stateOf, TYPED_IN_ITS_LINE } from "../src/shared/items/line";
import { joinSheets } from "../src/shared/finance-sheets/join";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { ASKS_PAYMENT, type FormBooking } from "../src/tools/receipts-inbox/form-plan";
import { parseMdrSpec } from "../src/tools/receipts-inbox/mdr";
import { runRecord } from "../src/tools/receipts-inbox/record";
import { type FormAsk, FORM_SAYS, previewForm } from "../src/tools/receipts-inbox/records";
import { runFile } from "../src/tools/receipts-inbox/run";
import { signatureAt } from "../src/tools/receipts-inbox/signature-file";
import { contentMark, readStored } from "../src/tools/receipts-inbox/stored-scan";
import { PNG } from "./helpers/attachment-files";
import { breaking, everything, itemLines, openItem } from "./helpers/by-hand-world";
import {
  bankLine,
  chips,
  type Line,
  logOf,
  NOVEMBER,
  OCTOBER,
  RECEIPT,
  undoOf,
  whyKept,
} from "./helpers/file-step-world";
import {
  approve,
  askFor,
  formOn,
  type FormWorld,
  formWorld,
  importRecord,
  letterPdf,
  markOf,
  TYPED,
} from "./helpers/form-world";
import { pageTexts } from "./helpers/pdf-marks";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const DETAILS = 4;
const BAKERY: Line = ["06.10.2026", "Example Bakery", "€13.40"];
const BOOKS: Line = ["12.10.2026", "Example Books", "€30.00"];
const NAME = "Example Bakery_€13.40_06.10.2026_MDR.pdf";
const NAME_2 = "Example Bakery_€13.40_06.10.2026_MDR(2).pdf";
const FOLDER = "(10) October 2026 Receipts";
const DUPLICATES = "Duplicates";

const gridOf = (w: FormWorld) => w.sheets.tab(OCTOBER).grid;
const details = (w: FormWorld, row = 1) => gridOf(w)[row]![DETAILS]!.text;
const forms = (w: FormWorld) => w.drive.files.filter((f) => f.name.includes("_MDR"));
const folderName = (w: FormWorld, folderId: string) => w.drive.folders.find((f) => f.id === folderId)!.name;
/** Each form by its name and folder. */
const formsIn = (w: FormWorld) => forms(w).map((f) => [f.name, folderName(w, f.folderId)]);
const refusal = (status: number) => Object.assign(new Error("Not allowed"), { status });

/** Whether the first line has a form, by a chip or a link. */
const isOnLine = (w: FormWorld): boolean => {
  const { chipUris, links } = gridOf(w)[1]![RECEIPT]!;
  return forms(w).some((f) => [...chipUris, ...links].includes(driveFileUrl(f.id)));
};

/** Google says no to every write with a chip in it. */
function refuseChips(w: FormWorld): void {
  const write = w.sheets.writeCells.bind(w.sheets);
  w.sheets.writeCells = (sheetId, writes) =>
    writes.some((c) => c.value.kind === "fileChip") ? Promise.reject(refusal(400)) : write(sheetId, writes);
}

/** Google says no to the chip and then to the link, so of a filing's writes only the note goes in. Mended by its answer. */
function refuseReceipt(w: FormWorld): () => void {
  const write = w.sheets.writeCells.bind(w.sheets);
  w.sheets.writeCells = (sheetId, writes) => {
    const kinds = writes.map((c) => c.value.kind);
    if (kinds.includes("fileChip")) return Promise.reject(refusal(400));
    return kinds.includes("hyperlink") ? Promise.reject(refusal(403)) : write(sheetId, writes);
  };
  return () => void (w.sheets.writeCells = write);
}

/** Puts the bank line's Missing Receipt item on the tab, open, as a label does. */
function label(w: FormWorld, { line }: FormAsk, over: Partial<FoundItem> = {}): void {
  const subject = parseBankLineKey(line.key)!;
  openItem(w, 1, "", { key: { kind: 1, subject, fingerprint: null }, waitFrom: null, ...over });
}

async function oneLine(lines: Line[] = [BAKERY]) {
  const w = await formWorld(lines);
  return { w, ask: askFor(w) };
}

async function filedForm(w: FormWorld, ask: FormAsk) {
  const { checked, filed } = await approve(w, ask);
  if (filed?.is !== "done") throw new Error(JSON.stringify(filed ?? checked));
  return { filed, form: forms(w).at(-1)! };
}

describe("a form for a bank line", () => {
  it("goes into the line's month folder, on the line and out of the list, all one Change of a single action", async () => {
    const w = await formWorld([BOOKS, BAKERY]);
    gridOf(w)[2]![DETAILS] = cell("Craft morning");
    const ask = askFor(w, 3);
    const { filed, form } = await filedForm(w, ask);

    expect(formsIn(w)).toEqual([[NAME, FOLDER]]);
    expect(chips(w)).toEqual([[`${OCTOBER} ${BAKERY.join(" ")}`, form.id]]);
    expect([details(w, 1), details(w, 2)]).toEqual(["", "Craft morning; Missing Receipt Form"]);

    const { stored } = readStored(form.properties!);
    expect(stored.decisions).toEqual({ record: "missing-receipt-form" });
    expect(stored.reading).toEqual({
      read: { vendor: "Example Bakery", amount: "€13.40", date: "06.10.2026", kind: "receipt", paidBy: "card" },
      by: "admin",
      content: contentMark(form.md5Checksum!),
    });

    const { changes, runs } = await logOf(w);
    expect([runs.map((r) => r.kind), changes.size]).toEqual([["single action"], 1]);
    const [change] = [...changes.values()];
    expect(filed).toEqual({
      is: "done",
      change: change!.id,
      goesTo: { folder: FOLDER, name: NAME },
      missed: null,
      error: null,
    });
    expect(change!.why).toBe("The admin made and filed a Missing Receipt Form");
    // Nothing was kept of the item, so it is added closed, and names the Change that Reopen undoes.
    expect(itemLines(w)).toMatchObject([
      {
        key: { kind: 1, subject: parseBankLineKey(ask.line.key) },
        what: "Example Bakery, 06.10.2026, €13.40, October 2026",
        where: OCTOBER,
        how: "The admin made a Missing Receipt Form",
        change: change!.id,
      },
    ]);
    expect(stateOf(itemLines(w)[0]!)).toBe("closed");
  });

  it("is written as the command line's `record` and `file` write one, with what it says of itself beside", async () => {
    const app = await oneLine();
    gridOf(app.w)[1]![DETAILS] = cell("Snacks ");
    await filedForm(app.w, app.ask);

    const cli = (await oneLine()).w;
    gridOf(cli)[1]![DETAILS] = cell("Snacks ");
    const { disk, drive } = cli.ports;
    await disk.writeFile("/forms/form.pdf", await letterPdf());
    await disk.writeFile("/forms/sig.png", PNG);
    const spec = parseMdrSpec({
      kind: "missing-receipt-form",
      vendor: "Example Bakery",
      bankText: "Example Bakery",
      date: "06.10.2026",
      purchaseDate: "06.10.2026",
      amount: "€13.40",
      target: { tab: OCTOBER, row: 2 },
      ...TYPED,
      signer: "Alex Example",
      signedOn: "14.11.2026",
      template: "form.pdf",
      signature: "sig.png",
    });
    const target = resolveDriveTarget(cli.program, {});
    const { manifest } = await runRecord(
      {
        drive,
        readFile: (path) => disk.readFile(path),
        fileExists: async () => true,
        writeFile: (path, bytes) => disk.writeFile(path, bytes),
        makeDir: () => {},
        log: () => {},
      },
      {
        spec,
        specDir: "/forms",
        dryRun: false,
        today: parseDate("14.11.2026"),
        program: cli.program,
        inboxPath: receiptsInboxPath(cli.program, target, 2026),
        localDir: "/sandbox/local/records",
        manifest: { entries: [] },
      },
    );
    await runFile(
      { sheets: cli.sheets, drive, mergePdfs: cli.ports.mergePdfs, log: () => {} },
      {
        dryRun: false,
        manifest,
        aliases: cli.aliases,
        program: cli.program,
        years: [2026],
        mergedDir: "/sandbox/local/merged",
        targets: { sheet: cli.finance, drive: target, production: false },
      },
    );

    const written = (w: FormWorld) => {
      const [form, ...more] = forms(w);
      expect(more).toEqual([]);
      expect(form!.appProperties).toEqual({ receiptMd5: form!.md5Checksum });
      const { chipUris } = gridOf(w)[1]![RECEIPT]!;
      expect(chipUris).toEqual([driveFileUrl(form!.id)]);
      const sheet = JSON.stringify(w.sheets.tabs.map((t) => [t.title, t.grid])).replaceAll(form!.id, "the form");
      return { sheet, name: form!.name, folder: folderName(w, form!.folderId), mimeType: form!.mimeType };
    };
    expect(written(app.w)).toEqual(written(cli));
    expect(details(cli)).toBe("Snacks; Missing Receipt Form");
    // All that the app's has beside.
    expect(forms(cli)[0]!.properties).toEqual({});
    expect(Object.keys(forms(app.w)[0]!.properties!).sort()).toEqual([
      "reading.is",
      "reading.v",
      "scan.is",
      "scan.record",
      "scan.v",
    ]);
  });

  it("is signed with the picture, which is never uploaded by itself and is in no log row", async () => {
    const { w, ask } = await oneLine();
    const { form } = await filedForm(w, ask);
    expect(w.drive.uploads.map((u) => u.name)).toEqual([NAME]);
    const made = await pageTexts(w.drive.bytes.get(form.id)!);
    expect(made.map((t) => t.text)).toEqual(
      expect.arrayContaining([
        "Bread rolls and cakes",
        "Example group",
        "Alex Example",
        "Filled in by Example Program (Example Program GmbH) on 14.11.2026. Not a document from the vendor.",
      ]),
    );
    expect(Buffer.from(w.drive.bytes.get(form.id)!).includes("/Subtype /Image")).toBe(true);
    const { rows } = await logOf(w);
    expect(JSON.stringify(rows)).not.toMatch(/signature|Bread rolls|craft morning/i);
  });

  it("closes the item's own line when a label kept one, and gives a taken name a number", async () => {
    const { w, ask } = await oneLine();
    label(w, ask);
    w.drive.addFile(w.drive.addPath(["2026 Demo Finances", "Demo test", FOLDER]), NAME);
    const { filed } = await filedForm(w, ask);
    expect(filed.goesTo.name).toBe("Example Bakery_€13.40_06.10.2026_MDR(2).pdf");
    expect(itemLines(w).map((l) => [stateOf(l), l.change])).toEqual([["closed", filed.change]]);
  });

  it("closes the item's line that the other Mac added since the check, too", async () => {
    const { w, ask } = await oneLine();
    const { filed } = await approve(w, ask, { between: () => label(w, ask) });
    expect(filed).toMatchObject({ is: "done", missed: null });
    expect(itemLines(w).map(stateOf)).toEqual(["closed"]);
  });

  it("makes the month's folder under the run lock, and is refused while that is held, with nothing written", async () => {
    const w = await formWorld([BAKERY], { hasFolder: false });
    const ask = askFor(w);
    const before = everything(w);
    w.isLocked = true;
    expect((await approve(w, ask)).filed).toEqual({ is: "locked", why: "A run is going" });
    expect(everything(w)).toBe(before);
    w.isLocked = false;
    await filedForm(w, ask);
    expect(formsIn(w)).toEqual([[NAME, FOLDER]]);
  });

  it("goes into the older of two folders of the month, under a name that is free in both", async () => {
    const { w, ask } = await oneLine();
    const { id: older, parentId } = w.drive.folders.find((f) => f.name === FOLDER)!;
    const newer = await w.drive.createFolder(parentId, FOLDER);
    w.drive.addFile(newer, NAME);
    const { form } = await filedForm(w, ask);
    expect([form.name, form.folderId]).toEqual([NAME_2, older]);
  });

  it("goes on the line that was named when two are equal, and the other can have its own", async () => {
    const w = await formWorld([BAKERY, BAKERY]);
    const [first, second] = [askFor(w, 2), askFor(w, 3)];
    await filedForm(w, second);
    expect([details(w, 1), details(w, 2)]).toEqual(["", "Missing Receipt Form"]);
    expect((await filedForm(w, first)).filed.goesTo.name).toBe("Example Bakery_€13.40_06.10.2026_MDR(2).pdf");
    expect(new Set(chips(w).map(([, id]) => id)).size).toBe(2);
  });

  it.each<[string, (w: FormWorld) => void]>([
    ["refuses the chip", (w) => refuseChips(w)],
    ["drops the chip", (w) => void (w.sheets.dropsChips = true)],
  ])("gets a link where Sheets %s, as `file` gives one, and undo clears it", async (_, set) => {
    const { w, ask } = await oneLine();
    const before = JSON.stringify(gridOf(w));
    set(w);
    const { filed, form } = await filedForm(w, ask);
    expect(gridOf(w)[1]![RECEIPT]).toMatchObject({ text: NAME, links: [driveFileUrl(form.id)], chipUris: [] });
    await undoOf(w, filed.change, form.id);
    expect(JSON.stringify(gridOf(w))).toBe(before);
    expect(formsIn(w)).toEqual([[NAME, DUPLICATES]]);
  });
});

/** The bank's booking of the bakery's line. */
const BOOKING: FormBooking = {
  bookingDate: parseDate("06.10.2026"),
  amountCents: -1340,
  kind: "card",
  counterparty: "EXAMPLE BAKERY 03",
  purchasedAt: { date: parseDate("04.10.2026") },
};
const MONEY_IN = "This is money in. A Missing Receipt Form is only for a payment out.";
const WITHDRAWN = "This is a cash withdrawal. It needs no receipt, and so no form.";
const CATEGORY = 3;
const categorise = (w: FormWorld, category: string) => void (gridOf(w)[1]![CATEGORY] = cell(category));

const previewOf = async (w: FormWorld, ask: FormAsk) => {
  const preview = await previewForm(w.ports, formOn(w), ask);
  if (!preview.ok) throw new Error(preview.why);
  const texts = (await pageTexts(preview.pdf)).map((t) => t.text);
  return { ...preview, texts };
};

describe("which side a line is on", () => {
  /** What the line's form comes to, whatever the admin says, with nothing written. */
  async function refusedFor(w: FormWorld) {
    const ask = askFor(w);
    const before = everything(w);
    const preview = await previewForm(w.ports, formOn(w), ask);
    const { checked, filed } = await approve(w, ask, { mark: "seen" });
    expect([filed, everything(w), (await logOf(w)).rows]).toEqual([null, before, []]);
    expect(checked).toMatchObject(preview);
    return (preview as { why: string }).why;
  }

  it.each<[string, (w: FormWorld) => unknown]>([
    ["the tool spreadsheet's import record", (w) => importRecord(w, "tool", [...BAKERY, 13.4])],
    ["the finance sheet's own, while the other isn't there", (w) => importRecord(w, "finance", [...BAKERY, 13.4])],
    ["its Category", (w) => categorise(w, "Refund")],
    ["the bank's booking", (w) => (w.bookings = [{ ...BOOKING, amountCents: 1340 }])],
  ])("money in gets no form, told by %s", async (_, set) => {
    const { w } = await oneLine();
    await set(w);
    expect(await refusedFor(w)).toBe(MONEY_IN);
  });

  it.each<[string, (w: FormWorld) => unknown]>([
    ["its Category", (w) => categorise(w, "CASH WITHDRAW")],
    ["the bank's booking", (w) => (w.bookings = [{ ...BOOKING, kind: "cash", counterparty: "EXAMPLE CASH MACHINE" }])],
  ])("a cash withdrawal gets none, told by %s, also when the import record has it as a payment out", async (_, set) => {
    const { w } = await oneLine();
    await importRecord(w, "tool", [...BAKERY, -13.4]);
    await set(w);
    expect(await refusedFor(w)).toBe(WITHDRAWN);
  });

  it.each<[string, (w: FormWorld) => unknown]>([
    ["nothing has it", () => {}],
    [
      "the import record has a payment and its refund",
      (w) => importRecord(w, "tool", [...BAKERY, -13.4], [...BAKERY, 13.4]),
    ],
    [
      "the only booking of its day and amount is another vendor's",
      (w) => (w.bookings = [{ ...BOOKING, counterparty: "EXAMPLE GARAGE" }]),
    ],
  ])("where %s, the admin has to say that something was paid for, at the click too", async (_, set) => {
    const { w } = await oneLine();
    await set(w);
    const said = askFor(w);
    const mark = await markOf(w, said);
    const unsaid = askFor(w, 2, { isPayment: undefined });
    const before = everything(w);
    expect(await previewForm(w.ports, formOn(w), unsaid)).toMatchObject({ ok: false, why: ASKS_PAYMENT });
    expect((await approve(w, unsaid, { mark })).checked).toMatchObject({
      ok: false,
      changed: false,
      why: ASKS_PAYMENT,
    });
    expect([everything(w), (await logOf(w)).rows]).toEqual([before, []]);
    expect((await approve(w, said, { mark })).filed).toMatchObject({ is: "done" });
  });

  it.each<[string, (w: FormWorld) => unknown]>([
    ["the import record", (w) => importRecord(w, "tool", [...BAKERY, -13.4])],
    ["its own booking", (w) => (w.bookings = [BOOKING])],
  ])("asks nothing where %s says that it is a payment out", async (_, set) => {
    const { w } = await oneLine();
    await set(w);
    expect((await approve(w, askFor(w, 2, { isPayment: undefined }))).filed).toMatchObject({ is: "done" });
  });

  it("is told anew at the click: an import since then says that it is money in", async () => {
    const { w, ask } = await oneLine();
    const mark = await markOf(w, ask);
    await importRecord(w, "tool", [...BAKERY, 13.4]);
    expect((await approve(w, ask, { mark })).checked).toMatchObject({ ok: false, changed: true, why: MONEY_IN });
    expect(forms(w)).toEqual([]);
  });
});

describe("the bank's booking of another payment of that day and amount", () => {
  const OTHER = { ...BOOKING, counterparty: "EXAMPLE GARAGE 07" };

  it("puts neither its name nor its day on the form, while the export with the line's own isn't there", async () => {
    const { w, ask } = await oneLine();
    w.bookings = [OTHER];
    const { texts } = await previewOf(w, ask);
    expect(texts).toEqual(expect.arrayContaining(["Example Bakery", "October 6th, 2026"]));
    expect(texts.join()).not.toMatch(/GARAGE|October 4th/);
  });

  it("is the line's own once a vendor rule knows the bank's name for its vendor", async () => {
    const { w, ask } = await oneLine();
    w.bookings = [{ ...BOOKING, counterparty: "BKRY 12" }];
    expect((await previewOf(w, ask)).texts).toContain("Example Bakery");
    w.rules = [{ vendor: "Example Bakery", match: "bkry" }];
    expect((await previewOf(w, ask)).texts).toEqual(
      expect.arrayContaining(["Example Bakery (BKRY 12)", "October 4th, 2026"]),
    );
  });

  it("is nobody's when two lines share the day and the amount and an export has one booking", async () => {
    const { w, ask } = await oneLine([BAKERY, BAKERY]);
    w.bookings = [BOOKING];
    expect((await previewOf(w, ask)).texts).toEqual(expect.arrayContaining(["Example Bakery", "October 6th, 2026"]));
  });
});

describe("the form that is filed", () => {
  const filedTexts = async (w: FormWorld) => {
    const bytes = w.drive.bytes.get(forms(w)[0]!.id)!;
    return (await pageTexts(bytes)).map((t) => t.text);
  };

  it("is the one that was previewed, but for what was typed since", async () => {
    const { w, ask } = await oneLine();
    w.bookings = [BOOKING];
    const { texts, offer } = await previewOf(w, ask);
    const since = { ...ask, typed: { ...ask.typed, items: "Rolls" } };
    const { filed } = await approve(w, since, { mark: offer.mark });
    expect(filed).toMatchObject({ is: "done", goesTo: offer.goesTo });
    expect(await filedTexts(w)).toEqual(texts.map((t) => (t === ask.typed.items ? "Rolls" : t)));
  });

  const ANOTHER_PICTURE = Uint8Array.from([...PNG, 0]);

  it.each<[string, (w: FormWorld) => Promise<void>]>([
    ["the signature's picture", async (w) => void (w.signature = ANOTHER_PICTURE)],
    [
      "the blank form",
      async (w) => {
        const doc = await PDFDocument.load(await letterPdf());
        doc.getPage(0).drawText("Another form");
        w.drive.bytes.set(w.program.blankForm!, await doc.save());
      },
    ],
  ])("is refused, with nothing written, when this was changed since the preview: %s", async (_, change) => {
    const { w, ask } = await oneLine();
    const { offer } = await previewOf(w, ask);
    await change(w);
    const before = everything(w);
    const { checked } = await approve(w, ask, { mark: offer.mark });
    expect(checked).toEqual({ ok: false, changed: true, why: FORM_SAYS.papersChanged });
    expect([everything(w), (await logOf(w)).rows]).toEqual([before, []]);
  });

  it("is signed with the picture of the click's check, or not made", async () => {
    const { w, ask } = await oneLine();
    const { filed } = await approve(w, ask, { between: () => (w.signature = ANOTHER_PICTURE) });
    expect(filed).toEqual({ is: "refused", changed: true, why: FORM_SAYS.papersChanged });
    expect(forms(w)).toEqual([]);
  });
});

describe("a preview", () => {
  it("gives the PDF and where it files to, by the bank's booking, and writes nothing", async () => {
    const { w } = await oneLine();
    w.bookings = [BOOKING];
    const ask = askFor(w, 2, { paidBy: undefined });
    const before = everything(w);
    const preview = await previewForm(w.ports, formOn(w), ask);
    if (!preview.ok) throw new Error(preview.why);
    expect(preview.offer).toEqual({
      filesTo: "Files to: Example Bakery, 06.10.2026, €13.40, October",
      goesTo: { folder: FOLDER, name: NAME },
      warnings: [],
      replaces: null,
      mark: await markOf(w, ask),
    });
    const texts = (await pageTexts(preview.pdf)).map((t) => t.text);
    expect(texts).toEqual(expect.arrayContaining(["Example Bakery (EXAMPLE BAKERY 03)", "October 4th, 2026"]));
    expect([everything(w), w.drive.uploads, (await logOf(w)).rows]).toEqual([before, [], []]);
    // The mark is the click's: what it says it does, it does.
    expect((await approve(w, ask, { mark: preview.offer.mark })).filed).toMatchObject({ is: "done" });
  });

  it("says so when the line is gone, or the form can't be made", async () => {
    const { w, ask } = await oneLine();
    w.signature = null;
    expect(await previewForm(w.ports, formOn(w), ask)).toEqual({ ok: false, why: FORM_SAYS.noSignature });
    gridOf(w)[1]![2] = cell("€15.20");
    expect(await previewForm(w.ports, formOn(w), ask)).toEqual({ ok: false, why: FORM_SAYS.lineGone });
  });
});

const HAS_RECEIPT = "This payment has a receipt already.";
const OVER = /^This payment is over the €13\.39 limit for a Missing Receipt Form/;
const receipt = () => cell("Receipt.pdf", { chipUris: [driveFileUrl("another")] });

/** What can change about a line, its form's settings or this Mac, and what the click then says. */
const CHANGES: [what: string, change: (w: FormWorld) => void, why: string | RegExp][] = [
  ["the amount", (w) => void (gridOf(w)[1]![2] = cell("€15.20")), FORM_SAYS.lineGone],
  ["the date", (w) => void (gridOf(w)[1]![0] = cell("07.10.2026")), FORM_SAYS.lineGone],
  ["the vendor", (w) => void (gridOf(w)[1]![1] = cell("Example Garage")), FORM_SAYS.changed],
  ["its Category, to money in", (w) => categorise(w, "PAYMENT"), MONEY_IN],
  ["its Category, to a cash withdrawal", (w) => categorise(w, "CASH WITHDRAW"), WITHDRAWN],
  ["Details", (w) => void (gridOf(w)[1]![DETAILS] = cell("Snacks")), FORM_SAYS.changed],
  ["Receipt", (w) => void (gridOf(w)[1]![RECEIPT] = receipt()), HAS_RECEIPT],
  ["a link in Details", (w) => void (gridOf(w)[1]![DETAILS] = cell("a", { links: ["x"] })), FORM_SAYS.detailsHeld],
  ["the line's row", (w) => void gridOf(w).splice(1, 0, bankLine(BOOKS)), FORM_SAYS.changed],
  ["the limit", (w) => void (w.program = { ...w.program, formLimitCents: 1339 }), OVER],
  ["the signature, gone", (w) => void (w.signature = null), FORM_SAYS.noSignature],
  ["the signature, broken", (w) => void (w.signature = Buffer.from("no picture")), FORM_SAYS.badSignature],
];

describe("refuses, with nothing written or logged", () => {
  it.each(CHANGES)("when this changed since the admin looked: %s", async (what, change, why) => {
    const { w, ask } = await oneLine();
    const mark = await markOf(w, ask);
    change(w);
    const before = everything(w);
    const { checked, filed } = await approve(w, ask, { mark });
    // A row that moved is the same line all the same: only between the check and the write does it matter.
    if (what === "the line's row") return expect(filed).toMatchObject({ is: "done" });
    expect(checked).toMatchObject({ ok: false, why: typeof why === "string" ? why : expect.stringMatching(why) });
    expect([everything(w), (await logOf(w)).rows]).toEqual([before, []]);
  });

  it.each(CHANGES)("when this changed after the click's check, just before its write: %s", async (_, change, why) => {
    const { w, ask } = await oneLine();
    let before = "";
    const { filed } = await approve(w, ask, {
      between: () => {
        change(w);
        before = everything(w);
      },
    });
    expect(filed).toEqual({
      is: "refused",
      changed: true,
      why: typeof why === "string" ? why : expect.stringMatching(why),
    });
    expect([everything(w), (await logOf(w)).rows]).toEqual([before, []]);
  });

  it("up to the limit in Settings and not a cent more", async () => {
    const { w, ask } = await oneLine();
    w.program = { ...w.program, formLimitCents: 1340 };
    expect((await approve(w, ask)).filed).toMatchObject({ is: "done" });
  });

  it.each<[string, (w: FormWorld) => unknown, string]>([
    ["isn't in Drive", (w) => (w.drive.readBytes = () => Promise.reject(refusal(404))), FORM_SAYS.noBlankForm],
    [
      "is far too large",
      (w) => w.drive.bytes.set(w.program.blankForm!, new Uint8Array(5_000_001)),
      FORM_SAYS.noBlankForm,
    ],
    ["is no PDF", (w) => w.drive.bytes.set(w.program.blankForm!, Buffer.from("no form")), FORM_SAYS.badBlankForm],
  ])("when the blank form %s", async (_, change, why) => {
    const { w, ask } = await oneLine();
    change(w);
    expect((await approve(w, ask)).checked).toMatchObject({ ok: false, why });
  });

  it("when somebody typed in the closing cells of its item's line", async () => {
    const { w, ask } = await oneLine();
    label(w, ask);
    const { grid } = w.ports.sheet(w.tool.id).tab("Needs attention");
    grid[1]![grid[0]!.findIndex((c) => c.text === "How")] = cell("Asked the shop");
    expect((await approve(w, ask)).checked).toMatchObject({ ok: false, why: TYPED_IN_ITS_LINE });
  });

  it("for the second of two clicks, and files once", async () => {
    const { w, ask } = await oneLine();
    const mark = await markOf(w, ask);
    await approve(w, ask, { mark });
    expect((await approve(w, ask, { mark })).checked).toMatchObject({ ok: false, changed: true, why: HAS_RECEIPT });
    expect(forms(w)).toHaveLength(1);
  });

  it("for the second of two Macs, whose checks both passed: its last look finds the first one's form", async () => {
    const { w, ask } = await oneLine();
    const first = { is: "" };
    const { filed } = await approve(w, ask, {
      between: async () => Object.assign(first, (await approve(w, ask)).filed),
    });
    expect([first.is, filed]).toEqual(["done", { is: "refused", changed: true, why: HAS_RECEIPT }]);
    expect(forms(w)).toHaveLength(1);
  });
});

describe("on a line with an old N/A", () => {
  const NOTE = "No receipt needed: bank fee";
  const REPLACES =
    "This bank line has an N/A under Receipt, from an earlier Category that needed no receipt. The form replaces the N/A and its note in Details.";
  /** The bakery's line as a run marked it, with another Category since. */
  async function marked() {
    const { w, ask } = await oneLine();
    const row = gridOf(w)[1]!;
    [row[CATEGORY], row[DETAILS], row[RECEIPT]] = [cell("Meals"), cell(NOTE), cell("N/A")];
    return { w, ask };
  }
  /** Whether the line has a form, or what Receipt says, and Details. */
  const both = (w: FormWorld) => [isOnLine(w) ? "form" : gridOf(w)[1]![RECEIPT]!.text, details(w)];

  it.each([
    ["a chip", false],
    ["a link, where Sheets refuses the chip", true],
  ])("says so first, and goes in as %s with its note for the run's; undo brings both back", async (_, isLink) => {
    const { w, ask } = await marked();
    if (isLink) refuseChips(w);
    const preview = await previewForm(w.ports, formOn(w), ask);
    expect(preview).toMatchObject({ ok: true, offer: { replaces: REPLACES, warnings: [] } });
    const line = JSON.stringify(gridOf(w));
    const { filed, form } = await filedForm(w, ask);
    expect(both(w)).toEqual(["form", "Missing Receipt Form"]);
    await undoOf(w, filed.change, form.id);
    expect([JSON.stringify(gridOf(w)), formsIn(w)]).toEqual([line, [[NAME, DUPLICATES]]]);
    // And the line takes another form.
    expect((await filedForm(w, ask)).filed.goesTo.name).toBe(NAME);
  });

  it("stopped at any one call to Google has both cells or neither, and undo brings back the N/A and its note", async () => {
    const whole = await marked();
    const { ports: counted, count } = breaking(whole.w, 0, "before it lands");
    await approve(whole.w, whole.ask, { ports: counted });
    let undone = 0;
    for (const when of ["before it lands", "after it lands"] as const)
      for (let n = 1; n <= count.calls; n++) {
        const at = `call ${n} of ${count.calls} (${count.order[n - 1]}), ${when}`;
        const { w, ask } = await marked();
        const { ports } = breaking(w, n, when);
        const clicked = await approve(w, ask, { ports }).catch(() => null);
        expect([
          ["form", "Missing Receipt Form"],
          ["N/A", NOTE],
        ]).toContainEqual(both(w));
        const [form] = forms(w);
        if (clicked === null || form === undefined) continue;
        await undoOf(w, (clicked.filed as { change: string }).change, form.id);
        expect([both(w), formsIn(w)], at).toEqual([["N/A", NOTE], [[NAME, DUPLICATES]]]);
        undone++;
      }
    expect(undone).toBeGreaterThan(2);
  });

  it.each<[string, (row: ReturnType<typeof gridOf>[number]) => unknown]>([
    ["the Category needs no receipt still", (row) => (row[CATEGORY] = cell("Bank Fees"))],
    ["Details are a person's", (row) => (row[DETAILS] = cell("Agreed with the shop"))],
    ["Details are empty", (row) => (row[DETAILS] = cell(""))],
  ])("is refused while the N/A may stand: %s, also when that changes after the check", async (_, change) => {
    const { w, ask } = await marked();
    const why = expect.stringMatching(/^The Receipt cell isn't empty/) as string;
    const { filed } = await approve(w, ask, { between: () => change(gridOf(w)[1]!) });
    expect(filed).toEqual({ is: "refused", changed: true, why });
    expect((await approve(w, ask)).checked).toMatchObject({ ok: false, why });
    expect([forms(w), (await logOf(w)).rows]).toEqual([[], []]);
  });
});

describe("undo", () => {
  it("clears the chip, puts Details back and moves the form to Duplicates, where it still says what it is", async () => {
    const { w, ask } = await oneLine();
    gridOf(w)[1]![DETAILS] = cell("Snacks");
    label(w, ask);
    const before = JSON.stringify(gridOf(w));
    const { filed, form } = await filedForm(w, ask);
    await undoOf(w, filed.change, form.id);
    expect(JSON.stringify(gridOf(w))).toBe(before);
    expect(formsIn(w)).toEqual([[NAME, DUPLICATES]]);
    expect(readStored(forms(w)[0]!.properties!)).toMatchObject({
      later: false,
      stored: { decisions: { record: "missing-receipt-form" } },
    });
    expect(itemLines(w).map(stateOf)).toEqual(["open"]);
    // And the line takes another form.
    expect((await filedForm(w, ask)).filed.goesTo.name).toBe(NAME);
  });

  describe("on a line whose Details hold a number the log masks", () => {
    const NUMBER = "Booking 10000000";

    it("takes the note off and leaves the number, which no log row has", async () => {
      const { w, ask } = await oneLine();
      gridOf(w)[1]![DETAILS] = cell(NUMBER);
      label(w, ask);
      const before = JSON.stringify(gridOf(w));
      const { filed, form } = await filedForm(w, ask);
      expect(details(w)).toBe(`${NUMBER}; Missing Receipt Form`);
      await undoOf(w, filed.change, form.id);
      expect([JSON.stringify(gridOf(w)), formsIn(w)]).toEqual([before, [[NAME, DUPLICATES]]]);
      const log = JSON.stringify((await logOf(w)).rows);
      expect(log).toContain("Booking …; Missing Receipt Form");
      expect(log).not.toContain("10000000");
    });

    it("leaves a number that somebody put in place of the first, and takes the note off", async () => {
      const { w, ask } = await oneLine();
      gridOf(w)[1]![DETAILS] = cell(NUMBER);
      const { filed, form } = await filedForm(w, ask);
      gridOf(w)[1]![DETAILS] = cell("Booking 20000000; Missing Receipt Form");
      await undoOf(w, filed.change, form.id);
      expect([details(w), formsIn(w)]).toEqual(["Booking 20000000", [[NAME, DUPLICATES]]]);
    });

    it.each([
      ["words after the note", `${NUMBER}; Missing Receipt Form; asked twice`],
      ["other words before it", "Booked 10000000; Missing Receipt Form"],
      ["no note any more", NUMBER.replace("1", "2")],
    ])("keeps the filing whole once somebody left %s", async (_, theirs) => {
      const { w, ask } = await oneLine();
      gridOf(w)[1]![DETAILS] = cell(NUMBER);
      const { filed, form } = await filedForm(w, ask);
      gridOf(w)[1]![DETAILS] = cell(theirs);
      const line = JSON.stringify(gridOf(w));
      await undoOf(w, filed.change, form.id).catch(() => undefined);
      expect([JSON.stringify(gridOf(w)), formsIn(w)]).toEqual([line, [[NAME, FOLDER]]]);
    });

    it("leaves Details that had the words before the click", async () => {
      const { w, ask } = await oneLine();
      gridOf(w)[1]![DETAILS] = cell(`${NUMBER}; Missing Receipt Form`);
      const before = JSON.stringify(gridOf(w));
      const { filed, form } = await filedForm(w, ask);
      await undoOf(w, filed.change, form.id);
      expect([JSON.stringify(gridOf(w)), formsIn(w)]).toEqual([before, [[NAME, DUPLICATES]]]);
    });
  });

  it("leaves a form where it is once somebody has moved its chip to another line", async () => {
    const w = await formWorld([BAKERY, BOOKS]);
    const { filed, form } = await filedForm(w, askFor(w));
    const [from, to] = [gridOf(w)[1]!, gridOf(w)[2]!];
    [to[RECEIPT], from[RECEIPT]] = [from[RECEIPT]!, cell("")];
    await undoOf(w, filed.change, form.id).catch(() => undefined);
    expect([formsIn(w), chips(w).length]).toEqual([[[NAME, FOLDER]], 1]);
  });

  it("a line whose chip somebody deleted takes a new form: nothing has to be undone first", async () => {
    const { w, ask } = await oneLine();
    await filedForm(w, ask);
    gridOf(w)[1]![RECEIPT] = cell("");
    const { filed, form } = await filedForm(w, ask);
    expect([filed.goesTo.name, chips(w).map(([, id]) => id)]).toEqual([NAME_2, [form.id]]);
  });

  it.each([
    ["whole", false, "Snacks"],
    ["whole, after a masked number", false, "Booking 10000000"],
    ["whose line never got it", true, "Snacks"],
  ])(
    "of a filing %s, broken off at any call to Google and done again, ends the same",
    { timeout: 120_000 },
    async (_, isHalf, had) => {
      /** The undo, with its `n`th call failing; none for 0. */
      const undoBreaking = async (n: number, when: "before it lands" | "after it lands") => {
        const { w, ask } = await oneLine();
        gridOf(w)[1]![DETAILS] = cell(had);
        label(w, ask);
        const line = JSON.stringify(gridOf(w));
        const write = w.sheets.writeCells.bind(w.sheets);
        if (isHalf) w.sheets.writeCells = () => Promise.reject(refusal(403));
        const { filed } = await approve(w, ask);
        w.sheets.writeCells = write;
        const { change } = filed as { change: string };
        const [form] = forms(w);
        const { ports, count } = breaking(w, n, when);
        const { openSheets, openDrive } = ports;
        const broken = { ...w, ports: { ...w.ports, openSheets, openDrive } };
        await undoOf(broken, change, form!.id).catch(() => undefined);
        w.runs = broken.runs;
        // Undone whole already, a second undo has nothing to do.
        if (n > 0) await undoOf(w, change, form!.id).catch(() => undefined);
        return { count, end: [formsIn(w), JSON.stringify(gridOf(w)) === line, itemLines(w).map(stateOf)] };
      };
      const { count, end } = await undoBreaking(0, "before it lands");
      expect(end).toEqual([[[NAME, DUPLICATES]], true, ["open"]]);
      for (const when of ["before it lands", "after it lands"] as const)
        for (let n = 1; n <= count.calls; n++)
          expect((await undoBreaking(n, when)).end, `call ${n} (${count.order[n - 1]}), ${when}`).toEqual(end);
    },
  );
});

describe("a filing that stops half way", () => {
  /** Fails every write to the finance sheet from here on. */
  function failLine(w: FormWorld, err: Error): () => void {
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = () => Promise.reject(err);
    return () => void (w.sheets.writeCells = write);
  }

  it.each([
    ["refused by Google", refusal(403), "The form isn't on the bank line."],
    ["not answered", refusal(503), "It isn't known whether the form is on the bank line: Google didn't answer."],
  ])(
    "with the line's write %s: the answer names the folder, and undo moves the form to Duplicates",
    async (_, err, left) => {
      const { w, ask } = await oneLine();
      gridOf(w)[1]![DETAILS] = cell("Snacks");
      const mend = failLine(w, err);
      const { filed } = await approve(w, ask);
      mend();
      expect(filed).toEqual({
        is: "part",
        done: [`The form is in the folder "${FOLDER}".`],
        left: [left, "Undo moves the form to Duplicates."],
        change: expect.stringMatching(/-1$/) as string,
        error: err,
      });
      expect([chips(w), details(w), itemLines(w)]).toEqual([[], "Snacks", []]);

      const [first] = forms(w);
      const { change } = filed as { change: string };
      if (left === "The form isn't on the bank line.") {
        await undoOf(w, change, first!.id);
        expect([formsIn(w), details(w)]).toEqual([[[NAME, DUPLICATES]], "Snacks"]);
        expect((await approve(w, ask)).filed).toMatchObject({ is: "done" });
        return;
      }
      // Asked again before the undo, the line gets a form of its own, and undo then takes the first alone.
      const { form } = await filedForm(w, ask);
      const line = JSON.stringify(gridOf(w));
      await undoOf(w, change, first!.id);
      expect(formsIn(w)).toEqual([
        [NAME, DUPLICATES],
        [NAME_2, FOLDER],
      ]);
      expect([chips(w).map(([, id]) => id), JSON.stringify(gridOf(w))]).toEqual([[form.id], line]);
    },
  );

  it("on a line with an equal: undo leaves the other's form and its note alone, also when the line is gone by then", async () => {
    const w = await formWorld([BAKERY, BAKERY]);
    const { form } = await filedForm(w, askFor(w, 3));
    const mend = failLine(w, refusal(403));
    const { filed } = await approve(w, askFor(w, 2));
    mend();
    gridOf(w).splice(1, 1);
    const other = JSON.stringify(gridOf(w));
    await undoOf(w, (filed as { change: string }).change, forms(w)[1]!.id);
    expect([JSON.stringify(gridOf(w)), chips(w).map(([, id]) => id)]).toEqual([other, [form.id]]);
    expect(formsIn(w)).toEqual([
      [NAME, FOLDER],
      [NAME_2, DUPLICATES],
    ]);
  });

  it("and somebody links the form on the line themselves, by a link of another form: undo leaves it there", async () => {
    const { w, ask } = await oneLine();
    const mend = failLine(w, refusal(503));
    const { filed } = await approve(w, ask);
    mend();
    const [form] = forms(w);
    gridOf(w)[1]![RECEIPT] = cell("The form", { links: [`https://drive.google.com/open?id=${form!.id}`] });
    await undoOf(w, (filed as { change: string }).change, form!.id).catch(() => undefined);
    expect(formsIn(w)).toEqual([[NAME, FOLDER]]);
  });

  it.each<[string, number, string]>([
    ["Details", DETAILS, "Asked the shop"],
    ["Receipt", RECEIPT, "N/A"],
    ["Vendor", 1, "Example Bakery East"],
  ])(
    "and somebody changes the line's %s after it: undo still moves the form, and leaves theirs",
    async (_, col, text) => {
      const { w, ask } = await oneLine();
      const mend = failLine(w, refusal(503));
      const { filed } = await approve(w, ask);
      mend();
      gridOf(w)[1]![col] = cell(text);
      const theirs = JSON.stringify(gridOf(w));
      await undoOf(w, (filed as { change: string }).change, forms(w)[0]!.id);
      expect([formsIn(w), JSON.stringify(gridOf(w))]).toEqual([[[NAME, DUPLICATES]], theirs]);
      if (col !== RECEIPT) expect((await approve(w, askFor(w))).filed).toMatchObject({ is: "done" });
    },
  );

  it("where Sheets refuses the chip and then the link: the answer says that Details have the note, and undo clears it", async () => {
    const { w, ask } = await oneLine();
    const mend = refuseReceipt(w);
    const { filed } = await approve(w, ask);
    mend();
    expect(filed).toMatchObject({
      is: "part",
      done: [`The form is in the folder "${FOLDER}".`, `The bank line's Details say "Missing Receipt Form" already.`],
      // It promises nothing of Details: undo leaves them once somebody wrote there, or another form is on the line.
      left: ["The form isn't on the bank line.", "Undo moves the form to Duplicates."],
    });
    await undoOf(w, (filed as { change: string }).change, forms(w)[0]!.id);
    expect([details(w), formsIn(w)]).toEqual(["", [[NAME, DUPLICATES]]]);
  });

  it("where Sheets takes the chip and then the link, and shows neither: the form isn't said to be filed", async () => {
    const { w, ask } = await oneLine();
    label(w, ask);
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.dropsChips = true;
    w.sheets.writeCells = (sheetId, writes) =>
      write(
        sheetId,
        writes.filter((c) => c.value.kind !== "hyperlink"),
      );
    const { filed } = await approve(w, ask);
    w.sheets.writeCells = write;
    expect(filed).toMatchObject({
      is: "part",
      done: [`The form is in the folder "${FOLDER}".`, `The bank line's Details say "Missing Receipt Form" already.`],
      left: ["The form isn't on the bank line.", "Undo moves the form to Duplicates."],
      error: expect.objectContaining({ message: expect.stringMatching(/doesn't show it$/) }),
    });
    await undoOf(w, (filed as { change: string }).change, forms(w)[0]!.id);
    expect([details(w), gridOf(w)[1]![RECEIPT]!.text, formsIn(w)]).toEqual(["", "", [[NAME, DUPLICATES]]]);
  });

  it("the same on a line with a run's old N/A: undo puts the N/A and its note back", async () => {
    const { w, ask } = await oneLine();
    gridOf(w)[1]![RECEIPT] = cell("N/A");
    gridOf(w)[1]![DETAILS] = cell("No receipt needed: bank fee");
    const before = structuredClone(gridOf(w)[1]);
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.dropsChips = true;
    w.sheets.writeCells = (sheetId, writes) =>
      write(
        sheetId,
        writes.filter((c) => c.value.kind !== "hyperlink"),
      );
    const { filed } = await approve(w, ask);
    w.sheets.writeCells = write;
    expect(filed).toMatchObject({ is: "part", left: ["The form isn't on the bank line.", expect.any(String)] });
    await undoOf(w, (filed as { change: string }).change, forms(w)[0]!.id);
    expect([gridOf(w)[1], formsIn(w)]).toEqual([before, [[NAME, DUPLICATES]]]);
  });

  /** A filing that got its note into Details and neither chip nor link into Receipt; its Change. */
  async function onlyNoted(w: FormWorld, ask: FormAsk): Promise<string> {
    const mend = refuseReceipt(w);
    const { filed } = await approve(w, ask);
    mend();
    expect(details(w)).toMatch(/Missing Receipt Form$/);
    return (filed as { change: string }).change;
  }

  it.each([
    ["N/A", () => cell("N/A")],
    ["another receipt", receipt],
  ])(
    "with only its note in, and somebody puts %s in Receipt: undo clears the note and leaves theirs",
    async (_, of) => {
      const { w, ask } = await oneLine();
      gridOf(w)[1]![DETAILS] = cell("Snacks");
      const change = await onlyNoted(w, ask);
      gridOf(w)[1]![RECEIPT] = of();
      await undoOf(w, change, forms(w)[0]!.id);
      expect([details(w), formsIn(w)]).toEqual(["Snacks", [[NAME, DUPLICATES]]]);
      expect(gridOf(w)[1]![RECEIPT]).toEqual(of());
    },
  );

  it("with only its note in, after a number the log masks: undo takes the note off and leaves the number", async () => {
    const { w, ask } = await oneLine();
    gridOf(w)[1]![DETAILS] = cell("Booking 10000000");
    const change = await onlyNoted(w, ask);
    await undoOf(w, change, forms(w)[0]!.id);
    expect([details(w), formsIn(w)]).toEqual(["Booking 10000000", [[NAME, DUPLICATES]]]);
  });

  it.each([
    ["nothing", ""],
    ["a number the log masks", "Booking 10000000"],
  ])(
    "with only its note in, after %s, and the next click's form goes on the line: undo leaves the note, which is that form's by now",
    async (_, had) => {
      const { w, ask } = await oneLine();
      gridOf(w)[1]![DETAILS] = cell(had);
      const change = await onlyNoted(w, ask);
      const { form } = await filedForm(w, ask);
      const line = JSON.stringify(gridOf(w));
      await undoOf(w, change, forms(w)[0]!.id);
      expect([JSON.stringify(gridOf(w)), chips(w).map(([, id]) => id)]).toEqual([line, [form.id]]);
      expect(formsIn(w)).toEqual([
        [NAME, DUPLICATES],
        [NAME_2, FOLDER],
      ]);
    },
  );

  describe("before its item's closing is logged, and somebody then moves the chip", () => {
    const YEAR_2027 = "(1) January 2027";
    /** The form is on the line, and the log ends there. */
    async function notClosed() {
      const { w, ask } = await oneLine();
      const tool = w.ports.sheet(w.tool.id);
      const read = tool.readCells.bind(tool);
      const write = w.sheets.writeCells.bind(w.sheets);
      // The items are read once more after the line has the form.
      w.sheets.writeCells = async (...args) => {
        await write(...args);
        tool.readCells = () => Promise.reject(refusal(503));
      };
      const { filed } = await approve(w, ask);
      [tool.readCells, w.sheets.writeCells] = [read, write];
      expect(filed).toMatchObject({ is: "done", missed: expect.any(String) as string });
      const last = (await logOf(w)).rows.at(-1)!;
      expect([last.kind, last.where]).toEqual(["cell", "Finance sheet"]);
      const sheet2027 = w.ports.sheet("demo-finance-2027");
      await sheet2027.addMonth(YEAR_2027, [bankLine(["04.01.2027", "Example Books", "€22.22"])]);
      await sheet2027.addTab("Cash", [headerRow()]);
      w.joined = async (ports) =>
        joinSheets([
          { year: 2026, sheets: await ports.openSheets(w.finance) },
          { year: 2027, sheets: await ports.openSheets({ ...w.finance, id: "demo-finance-2027" }) },
        ]);
      return { w, change: (filed as { change: string }).change, form: forms(w)[0]!, sheet2027 };
    }

    it.each(["another month", "the Cash tab", "another year's month", "another year's Cash tab"])(
      "to %s: undo keeps the form where it is",
      async (where) => {
        const { w, form, sheet2027 } = await notClosed();
        const sheet = where.includes("year") ? sheet2027 : w.sheets;
        const title = where.includes("Cash") ? "Cash" : where.includes("year") ? YEAR_2027 : NOVEMBER;
        const { grid } = sheet.tab(title);
        if (grid.length === 1) grid.push(bankLine(BOOKS));
        const from = gridOf(w)[1]!;
        [grid[1]![RECEIPT], from[RECEIPT]] = [from[RECEIPT]!, cell("")];
        expect(await whyKept(w, form.id, "each")).toEqual([{ kind: "changed by hand", target: "cell" }]);
        expect(formsIn(w)).toEqual([[NAME, FOLDER]]);
      },
    );

    it("off every line: undo moves the form, with one request to each finance sheet for its tabs", async () => {
      const { w, change, form, sheet2027 } = await notClosed();
      gridOf(w)[1]![RECEIPT] = cell("");
      const asked: string[][] = [];
      for (const sheet of [w.sheets, sheet2027]) {
        const read = sheet.readTabs.bind(sheet);
        sheet.readTabs = (titles) => {
          asked.push([...titles]);
          return read(titles);
        };
      }
      await undoOf(w, change, form.id);
      expect([formsIn(w), details(w)]).toEqual([[[NAME, DUPLICATES]], ""]);
      expect(asked).toEqual([
        [OCTOBER, NOVEMBER, "Cash"],
        [YEAR_2027, "Cash"],
      ]);
    });
  });

  it("because somebody filled the line just before the write: theirs stays, and the form can go", async () => {
    const { w, ask } = await oneLine();
    const upload = w.drive.upload.bind(w.drive);
    w.drive.upload = async (opts) => {
      if (opts.name === NAME) gridOf(w)[1]![RECEIPT] = receipt();
      return upload(opts);
    };
    const { filed } = await approve(w, ask);
    expect(filed).toMatchObject({ is: "part", left: ["The form isn't on the bank line.", expect.anything()] });
    expect(chips(w).map(([, id]) => id)).toEqual(["another"]);
    expect(details(w)).toBe("");
    await undoOf(w, (filed as { change: string }).change, forms(w)[0]!.id);
    expect([formsIn(w), chips(w).length]).toEqual([[[NAME, DUPLICATES]], 1]);
  });

  it("because Drive never gave an answer to the upload: it says so, and undo finds the form when it is there", async () => {
    const { w, ask } = await oneLine();
    const upload = w.drive.upload.bind(w.drive);
    w.drive.upload = async (opts) => {
      await upload(opts);
      if (opts.name === NAME) throw refusal(503);
      return upload(opts);
    };
    const { filed } = await approve(w, ask);
    expect(filed).toMatchObject({
      is: "part",
      done: [],
      left: [
        `It isn't known whether the form is in the folder "${FOLDER}": Google didn't answer.`,
        "The form isn't on the bank line.",
        "If it's there, Undo moves it to Duplicates.",
      ],
    });
    await undoOf(w, (filed as { change: string }).change, forms(w)[0]!.id);
    expect(formsIn(w)).toEqual([[NAME, DUPLICATES]]);
  });

  it("at its item: the form is filed, the answer says what is missing, and it can still be undone", async () => {
    const { w, ask } = await oneLine();
    label(w, ask);
    const tool = w.ports.sheet(w.tool.id);
    const batch = tool.batchUpdate.bind(tool);
    tool.batchUpdate = () => Promise.reject(refusal(503));
    const { filed } = await approve(w, ask);
    tool.batchUpdate = batch;
    expect(filed).toMatchObject({
      is: "done",
      missed: "The form is filed, but the Needs attention tab may not say so.",
    });
    expect([chips(w).length, itemLines(w).map(stateOf)]).toEqual([1, ["open"]]);
    await undoOf(w, (filed as { change: string }).change, forms(w)[0]!.id);
    expect([chips(w), details(w), formsIn(w)]).toEqual([[], "", [[NAME, DUPLICATES]]]);
  });

  it.each<[string, () => Promise<{ w: FormWorld; ask: FormAsk }>]>([
    [
      "with a labelled item",
      async () => {
        const { w, ask } = await oneLine();
        gridOf(w)[1]![DETAILS] = cell("Snacks");
        label(w, ask);
        return { w, ask };
      },
    ],
    [
      "whose month has no folder yet",
      async () => {
        const w = await formWorld([BAKERY], { hasFolder: false });
        return { w, ask: askFor(w) };
      },
    ],
    [
      "where Sheets refuses the chip, so a link goes in by itself",
      async () => {
        const { w, ask } = await oneLine();
        refuseChips(w);
        return { w, ask };
      },
    ],
  ])(
    "%s, at any one call to Google: it never throws once something is written, undo takes back all there is, and a click after it files",
    { timeout: 120_000 },
    async (_, make) => {
      const whole = await make();
      const { ports: counted, count } = breaking(whole.w, 0, "before it lands");
      await approve(whole.w, whole.ask, { ports: counted });
      const ends = new Set<string>();
      for (const when of ["before it lands", "after it lands"] as const) {
        for (let n = 1; n <= count.calls; n++) {
          const at = `call ${n} of ${count.calls} (${count.order[n - 1]}), ${when}`;
          const { w, ask } = await make();
          const [before, line] = [everything(w), JSON.stringify(gridOf(w))];
          const { ports } = breaking(w, n, when);
          const clicked = await approve(w, ask, { ports }).catch((err: unknown) => err);
          if (clicked instanceof Error) {
            expect(everything(w), at).toBe(before);
            ends.add("thrown");
          } else {
            const filed = (clicked as Awaited<ReturnType<typeof approve>>).filed!;
            expect(["done", "part"], at).toContain(filed.is);
            ends.add(filed.is);
            const { change } = filed as { change: string | null };
            const [form, ...more] = forms(w);
            expect(more, at).toEqual([]);
            // What it says is so.
            if (filed.is === "part") {
              const said = [...filed.done, ...filed.left];
              expect(isOnLine(w), at).toBe(false);
              expect(said.includes(`The form is in the folder "${FOLDER}".`) && form === undefined, at).toBe(false);
              expect(said.includes(`The form isn't in the folder "${FOLDER}".`) && form !== undefined, at).toBe(false);
              expect(said.includes("Undo moves the form to Duplicates.") && form === undefined, at).toBe(false);
              const isNoted = details(w).includes("Missing Receipt Form");
              expect(said.includes(`The bank line's Details say "Missing Receipt Form" already.`), at).toBe(isNoted);
            } else {
              expect(isOnLine(w), at).toBe(true);
              if ((filed as { missed: string | null }).missed === null)
                expect(itemLines(w).map(stateOf), at).toEqual(["closed"]);
            }
            // With no form there, there is nothing to take back but a folder, which undo leaves.
            if (form !== undefined) await undoOf(w, change!, form.id);
            expect(JSON.stringify(gridOf(w)), at).toBe(line);
            expect(formsIn(w), at).toEqual(form === undefined ? [] : [[NAME, DUPLICATES]]);
          }
          expect((await approve(w, ask)).filed, at).toMatchObject({ is: "done" });
          expect(
            formsIn(w).filter(([, folder]) => folder === FOLDER),
            at,
          ).toEqual([[NAME, FOLDER]]);
          expect(isOnLine(w), at).toBe(true);
        }
      }
      expect(ends).toEqual(new Set(["thrown", "done", "part"]));
    },
  );
});

describe("the signature's file", () => {
  it("gives the picture as it is now, and null when none is installed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "signature-"));
    try {
      const path = join(dir, "signature.png");
      const signature = signatureAt(path);
      expect(await signature()).toBeNull();
      writeFileSync(path, PNG);
      expect(await signature()).toEqual(PNG);
      await expect(signatureAt(dir)()).rejects.toThrow("EISDIR");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe("what reaches it", () => {
  const INBOX = "src/tools/receipts-inbox";
  const [RECORDS, SIGNATURE] = ["records", "signature-file"].map((name) => `${INBOX}/${name}.ts`);
  const APP = "src/app/server";
  const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
  const naming = (names: RegExp) => files.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8"))).sort();
  const importers = (to: string) =>
    [...fileEdges("src").edges, ...fileEdges("scripts").edges].flatMap((e) => (e.to === to ? [e.from] : [])).sort();

  it("is the app's forms.ts alone: no other route, run kind, tool or script", () => {
    expect(importers(RECORDS!)).toEqual([`${APP}/forms.ts`]);
    expect(naming(/\b(?:fileForm|previewForm|prepareForms|lineForForm)\b/)).toEqual([`${APP}/forms.ts`, RECORDS]);
    // Only the launch gives the picture, and only it has the path.
    expect([importers(SIGNATURE!), naming(/signature-file|\bsignatureAt\b/)]).toEqual([
      [`${APP}/start.ts`],
      [`${APP}/start.ts`, SIGNATURE],
    ]);
  });

  // It makes a file, writes on a bank line and closes an item: a one-way door.
  it("filing a form is reached by its route alone: no other route, run step, tool, script or entry point", () => {
    expect(naming(/\bapproveForm\b/)).toEqual([`${APP}/forms.ts`, `${APP}/routes/forms.ts`]);
    // It is the one place that files, and what the routes take beside it only reads.
    const forms = readFileSync(join(REPO_ROOT, `${APP}/forms.ts`), "utf8");
    expect(forms.split("fileForm(")).toHaveLength(2);
    expect(forms.slice(0, forms.indexOf("export async function approveForm"))).not.toMatch(/fileForm\(|singleAction\(/);
    expect(importers(`${APP}/forms.ts`)).toEqual([`${APP}/routes/forms.ts`]);
    const routes = readFileSync(join(REPO_ROOT, `${APP}/routes/forms.ts`), "utf8");
    expect(routes.match(/app\.(get|post|put|patch|delete|all)\("[^"]*"/g)).toEqual([
      'app.post("/api/forms/prepare"',
      'app.post("/api/forms/preview"',
      'app.post("/api/forms/approve"',
    ]);
    // The two before it only read.
    expect(routes.split("await approveForm(")).toHaveLength(2);
    expect(routes.indexOf("await approveForm(")).toBeGreaterThan(routes.indexOf('app.post("/api/forms/approve"'));
  });
});
