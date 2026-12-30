// What a caller that isn't the command line can ask of runFile: only some scans, properties on a combined file, and
// readings that must agree with their line's vendor. Without them it is receipts-inbox-run.test.ts's. Synthetic data only.

import { describe, expect, it } from "vitest";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { undoneKey } from "../src/tools/receipts-inbox/auto-file";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { type InboxRunOptions, type InboxRunResult, runFile } from "../src/tools/receipts-inbox/run";
import { FakeSheets, type RowSpec, TEST_DRIVE, TEST_SHEET, YEAR_FOLDER } from "./amazon-receipts-fakes";
import { TEST_PROGRAM } from "./helpers/program";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

const JUNE = "(6) June 2026";
const ROW: RowSpec = { date: "08.06.2026", vendor: "Kaufmuster", amount: "€25.60" };
const READ = { vendor: "Kaufmuster", amount: "€25.60", date: "07.06.2026", kind: "receipt", paidBy: "card" };

const scan = (fileId: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  fileId,
  driveName: `Scan ${fileId}.pdf`,
  md5: `md5-${fileId}`,
  localPath: `downloads/receipts-inbox/${fileId}.pdf`,
  status: "new",
  read: READ,
  ...over,
});

type Over = Partial<
  Pick<InboxRunOptions, "only" | "mergedProperties" | "movedProperties" | "vendorMustAgree" | "undone" | "notes">
>;

/** `file` on June's rows, with every scan in the inbox but those named as missing. */
async function file(
  rows: RowSpec[],
  scans: Record<string, unknown>[],
  over: Over = {},
  opts: { missing?: string[]; other?: string } = {},
): Promise<{ result: InboxRunResult; drive: FakeInboxDrive; sheets: FakeSheets }> {
  const manifest: Manifest = validateManifest({ entries: scans });
  const sheets = new FakeSheets({ [JUNE]: rows });
  const drive = new FakeInboxDrive();
  const inbox = drive.addPath([YEAR_FOLDER, "TEST", "Receipts inbox"]);
  for (const e of manifest.entries)
    if (!opts.missing?.includes(e.fileId)) drive.addScan(inbox, e.fileId, e.driveName, e.md5);
  if (opts.other) drive.addScan(inbox, opts.other, "Photo.jpg", "md5-photo", "image/jpeg");
  const result = await runFile(
    { sheets, drive, mergePdfs: async () => ({ pages: 2, md5: "md5-merged" }), log: () => {} },
    {
      dryRun: false,
      manifest,
      aliases: parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
      program: TEST_PROGRAM,
      years: [2026],
      mergedDir: "downloads/receipts-inbox/merged",
      targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
      ...over,
    },
  );
  return { result, drive, sheets };
}

const told = (r: InboxRunResult) => ({
  filed: r.filed.map((f) => f.fileId),
  needsYou: r.needsYou.map((n) => `${n.fileId} ${n.kind}`),
  waiting: r.waiting.map((s) => s.fileId),
  cash: r.cash.map((s) => s.fileId),
  leftOut: r.duplicates.length + r.discarded.length + (r.notInTestInbox?.length ?? 0),
});
const NOTHING = { filed: [], needsYou: [], waiting: [], cash: [], leftOut: 0 };

describe("notes", () => {
  it("go after what Details hold, and without one the two amounts go in an empty cell only", async () => {
    const scans = [scan("a", { target: { tab: JUNE, row: 2 } })];
    for (const [notes, details] of [
      [new Map([["a", "Receipt €24.50; charge €30.00: tip"]]), "Lunch; Receipt €24.50; charge €30.00: tip"],
      [undefined, "Lunch"],
    ] as const) {
      const { sheets } = await file([{ ...ROW, amount: "€30.00", details: "Lunch" }], scans, notes ? { notes } : {});
      expect((await sheets.readCells(JUNE))[1]![4]!.text).toBe(details);
    }
  });
});

describe("only", () => {
  it("files the scans asked for, and neither files nor tells of the others", async () => {
    const other = { ...READ, amount: "€9.00" };
    const rows = [ROW, { ...ROW, amount: "€9.00" }];
    const scans = [
      scan("a"),
      scan("b", { read: other }),
      scan("waits", { read: { ...READ, amount: "€1.00" } }),
      scan("cash", { read: { ...READ, paidBy: "cash" } }),
      scan("unread", { read: null }),
      scan("copy", { duplicateOf: "Scan a.pdf" }),
      scan("discarded", { discarded: "Not business" }),
      scan("gone"),
    ];
    const { result, drive } = await file(rows, scans, { only: new Set(["a"]) }, { missing: ["gone"], other: "photo" });
    expect(told(result)).toEqual({ ...NOTHING, filed: ["a"] });
    expect(drive.moves.map((m) => m.fileId)).toEqual(["a"]);
    expect(result.manifest.entries.map((e) => e.status)).toEqual(["filed", ...Array<string>(7).fill("new")]);

    const all = await file(rows, scans, {}, { missing: ["gone"], other: "photo" });
    expect(told(all.result)).toEqual({
      filed: ["a", "b"],
      needsYou: ["unread unread", "photo not-a-pdf"],
      waiting: ["waits"],
      cash: ["cash"],
      leftOut: 3,
    });
  });

  it("still counts the others as wanting their rows: a row two want goes to a person", async () => {
    const { result, sheets } = await file([ROW], [scan("a"), scan("b")], { only: new Set(["a"]) });
    expect(told(result)).toEqual({ ...NOTHING, needsYou: ["a clash"] });
    expect(sheets.writes).toEqual([]);
  });

  it("leaves a row to the scan a person named it for, though that scan isn't asked for", async () => {
    const scans = [scan("a"), scan("b", { target: { tab: JUNE, row: 2 } })];
    expect(told((await file([ROW], scans, { only: new Set(["a"]) })).result)).toEqual({ ...NOTHING, waiting: ["a"] });
  });

  it("doesn't count one that couldn't be filed, just as when all are asked for", async () => {
    const page = { ...READ, amount: "€3.00" };
    for (const scans of [
      [scan("a"), scan("b", { discarded: "Not business" })],
      [scan("a"), scan("b", { parts: ["Scan page.pdf"] }), scan("page", { read: { unreadable: "Too dark" } })],
      [scan("a"), scan("gone")],
      [scan("a"), scan("b", { parts: ["Scan gone.pdf"] }), scan("gone", { read: page })],
    ])
      expect((await file([ROW], scans, { only: new Set(["a"]) }, { missing: ["gone"] })).result.filed).toHaveLength(1);
  });

  it("takes a group by its main scan", async () => {
    const scans = [scan("a", { parts: ["Scan b.pdf"] }), scan("b", { read: { ...READ, amount: "€3.00" } })];
    expect(told((await file([ROW], scans, { only: new Set(["a"]) })).result).filed).toEqual(["a"]);
    expect(told((await file([ROW], scans, { only: new Set(["b"]) })).result)).toEqual(NOTHING);
  });
});

describe("mergedProperties", () => {
  const pages = [scan("a", { parts: ["Scan b.pdf"] }), scan("b", { read: { ...READ, amount: "€3.00" } })];

  it("go on the combined file, from its main scan, and on no scan", async () => {
    const { drive } = await file([ROW], pages, {
      mergedProperties: async (main, { md5, folder }) => ({
        id: "given",
        properties: { vendor: readVendor(main.read), md5, month: folder.at(-1)! },
        appProperties: { from: main.fileId },
      }),
    });
    const properties = { vendor: "Kaufmuster", md5: "md5-merged", month: drive.folderName(drive.moves[0]!.opts.to) };
    expect(drive.uploads.map((u) => [u.id, u.properties, u.appProperties])).toEqual([
      ["given", properties, { from: "a", receiptMd5: "md5-merged" }],
    ]);
    expect(drive.propertyWrites).toEqual([{ fileId: "given", properties }]);
  });

  it("aren't set without the option", async () => {
    const { drive } = await file([ROW], pages);
    expect(drive.uploads).toHaveLength(1);
    expect(drive.uploads[0]).not.toHaveProperty("properties");
  });
});

describe("movedProperties", () => {
  const pages = [scan("a", { parts: ["Scan b.pdf"] }), scan("b", { read: { ...READ, amount: "€3.00" } })];

  it("are asked for all of a receipt's scans before its row is written and before the first moves, and go on each", async () => {
    const asked: string[] = [];
    const { drive } = await file([ROW], pages, {
      movedProperties: async ({ fileId }, folder) => {
        asked.push(`${fileId} ${folder.at(-1)}`);
        return { of: fileId, asked: String(asked.length) };
      },
    });
    const month = drive.folderName(drive.moves[0]!.opts.to);
    expect(asked).toEqual([`a ${month}`, `b ${month}`, `a ${month}`, `b ${month}`]);
    expect(drive.moves.map((m) => [m.fileId, m.opts.properties])).toEqual([
      ["a", { of: "a", asked: "3" }],
      ["b", { of: "b", asked: "4" }],
    ]);
  });

  it.each([
    ["write nothing of the receipt when one can't be had", 1, 0, ["a error"]],
    ["move no scan of the receipt when one can't be had once its row is written", 2, 1, ["a error", "b error"]],
  ])("%s", async (_, refusedAt, written, needsYou) => {
    let asks = 0;
    const { drive, sheets, result } = await file([ROW], pages, {
      movedProperties: async ({ fileId }) => {
        if (fileId === "b" && ++asks === refusedAt) throw new Error("It changed");
        return {};
      },
    });
    expect([drive.moves, drive.uploads.length, sheets.writes.length]).toEqual([[], written, written]);
    expect(told(result)).toEqual({ ...NOTHING, needsYou });
  });

  it("aren't set without the option", async () => {
    const { drive } = await file([ROW], pages);
    expect(drive.moves).toHaveLength(2);
    for (const { opts } of drive.moves) expect(opts).not.toHaveProperty("properties");
  });
});

const readVendor = (read: Manifest["entries"][number]["read"]): string =>
  read !== null && "vendor" in read ? read.vendor : "";

describe("vendorMustAgree", () => {
  const elsewhere: RowSpec = { ...ROW, vendor: "Example Garage" };

  it("sends the scans it names to a person when the one row of their amount is another vendor's", async () => {
    const named = { vendorMustAgree: new Set(["a"]) };
    expect(told((await file([elsewhere], [scan("a")], named)).result)).toEqual({
      ...NOTHING,
      needsYou: ["a vendor-disagrees"],
    });
    expect(told((await file([elsewhere], [scan("a")])).result).filed).toEqual(["a"]);
    expect(told((await file([elsewhere, ROW], [scan("a")], named)).result).filed).toEqual(["a"]);
  });

  it("leaves the row a person named to them", async () => {
    const scans = [scan("a", { target: { tab: JUNE, row: 2 } })];
    expect(told((await file([elsewhere], scans, { vendorMustAgree: new Set(["a"]) })).result).filed).toEqual(["a"]);
  });
});

describe("undoneKey with no row", () => {
  it("keeps the receipt off every row, and names each it would have gone to", async () => {
    const rows = [ROW, { ...ROW, date: "09.06.2026" }];
    const { result } = await file(rows, [scan("a")], { undone: new Set([undoneKey("a")]) });
    expect(result.needsYou.map((n) => [n.kind, n.candidates.map((c) => c.rowIndex)])).toEqual([["undone", [1, 2]]]);
    expect(result.filed).toEqual([]);
  });

  it("leaves the rows to the other receipts", async () => {
    const { result } = await file([ROW], [scan("a"), scan("b")], { undone: new Set([undoneKey("a")]) });
    expect(told(result)).toEqual({ ...NOTHING, filed: ["b"], needsYou: ["a undone"] });
  });
});
