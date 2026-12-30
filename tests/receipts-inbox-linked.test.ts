// A scan in the inbox that a row links to, when no run says that it left it there: somebody linked it by hand, perhaps to
// the wrong row, or a run ended before it could say so. The command line does what it did before `file` moved any. With
// `recover`, as in the app, `file` moves it when it could have put it on that row itself, and no other.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { validateManifest } from "../src/tools/receipts-inbox/manifest";
import { runFile } from "../src/tools/receipts-inbox/run";
import { FakeSheets, filledCell, type RowSpec, TEST_DRIVE, TEST_SHEET, YEAR_FOLDER } from "./amazon-receipts-fakes";
import { TEST_PROGRAM } from "./helpers/program";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

const JUNE = "(6) June 2026";
const JULY = "(7) July 2026";
const READ = { vendor: "Kaufmuster", amount: "€25.60", date: "07.06.2026", kind: "receipt", paidBy: "card" };
const FITS: RowSpec = { date: "08.06.2026", vendor: "Kaufmuster", amount: "€25.60" };
const OTHER: RowSpec = { date: "20.06.2026", vendor: "Example Books", amount: "€99.00" };
const linked = (row: RowSpec, id = "a"): RowSpec => ({ ...row, receipt: filledCell(id) });
const scan = (id: string, over: object = {}) => ({
  fileId: id,
  driveName: `Scan ${id}.pdf`,
  md5: `md5-${id}`,
  localPath: `downloads/receipts-inbox/${id}.pdf`,
  status: "new",
  read: READ,
  ...over,
});

interface Case {
  rows: Record<string, RowSpec[]>;
  scans: object[];
  /** A file in June's folder already, with this content. */
  inJune?: string;
}

/** What `file` does: every scan it moves, and what it says of the others. */
async function play({ rows, scans, inJune }: Case, recover: boolean) {
  const sheets = new FakeSheets(rows);
  const drive = new FakeInboxDrive();
  const inbox = drive.addPath([YEAR_FOLDER, "TEST", "Receipts inbox"]);
  const manifest = validateManifest({ entries: scans });
  for (const e of manifest.entries) drive.addScan(inbox, e.fileId, e.driveName, e.md5);
  if (inJune) drive.addScan(drive.addPath([YEAR_FOLDER, "TEST", "(6) June Receipts"]), "old", "Old.pdf", inJune);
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
      recover,
    },
  );
  expect(result.problems).toEqual([]);
  return [
    ...drive.moves.map((m) => `${m.fileId} moved to ${drive.folderName(m.opts.to)} / ${m.opts.name}`),
    ...result.filed.map((f) => `${f.fileId} filed on ${f.row.tab} row ${f.row.rowIndex + 1}`),
    ...result.needsYou.map((n) => `${n.fileId} ${n.kind}`),
    ...result.waiting.map((s) => `${s.fileId} waiting`),
    ...result.cash.map((s) => `${s.fileId} cash`),
  ];
}

const IN_JUNE = "a moved to (6) June Receipts / Kaufmuster_€25.60_08.06.2026.pdf";

describe("a linked scan `file` couldn't have put on that row", () => {
  it.each<[string, Case, string[]]>([
    [
      "a row of another amount, with its own row open: it is filed on its own",
      { rows: { [JUNE]: [FITS, linked(OTHER)] }, scans: [scan("a")] },
      [IN_JUNE, `a filed on ${JUNE} row 2`],
    ],
    [
      "a row of another amount, with no row of its own yet: it waits",
      { rows: { [JUNE]: [linked(OTHER)] }, scans: [scan("a")] },
      ["a waiting"],
    ],
    [
      "another month's row of its amount: it is filed on its own",
      { rows: { [JUNE]: [FITS], [JULY]: [linked({ ...FITS, date: "28.07.2026" })] }, scans: [scan("a")] },
      [IN_JUNE, `a filed on ${JUNE} row 2`],
    ],
    [
      "a row dated in another year: it waits",
      { rows: { [JUNE]: [linked({ ...FITS, date: "08.06.2062" })] }, scans: [scan("a")] },
      ["a waiting"],
    ],
    [
      "a row that fits, with its content in the month folder already: a possible copy",
      { rows: { [JUNE]: [linked(FITS)] }, scans: [scan("a", { md5: "md5-old" })], inJune: "md5-old" },
      ["a copy?"],
    ],
    [
      "a receipt paid with a personal card",
      { rows: { [JUNE]: [linked(FITS)] }, scans: [scan("a", { read: { ...READ, card: "1111" } })] },
      ["a personal-card?"],
    ],
    [
      "a receipt paid in cash",
      { rows: { [JUNE]: [linked(FITS)] }, scans: [scan("a", { read: { ...READ, paidBy: "cash" } })] },
      ["a cash"],
    ],
    [
      "a Missing Receipt Form whose date the row doesn't have: a possible copy",
      { rows: { [JUNE]: [linked(FITS)] }, scans: [scan("a", { mdr: true })] },
      ["a copy?"],
    ],
    [
      "a Missing Receipt Form that names the row, of another amount",
      {
        rows: { [JUNE]: [linked(OTHER)] },
        scans: [scan("a", { mdr: true, target: { tab: JUNE, row: 2 } })],
      },
      ["a target-invalid"],
    ],
    [
      "an invoice on another vendor's row",
      {
        rows: { [JUNE]: [linked({ ...FITS, vendor: "Example Garage" })] },
        scans: [scan("a", { read: { ...READ, kind: "invoice" } })],
      },
      ["a waiting"],
    ],
    ["two rows at once", { rows: { [JUNE]: [linked(FITS), linked(FITS)] }, scans: [scan("a")] }, ["a waiting"]],
    [
      "a row that fits, when a person names another: it is filed there",
      {
        rows: { [JUNE]: [linked(FITS), { ...FITS, date: "09.06.2026" }] },
        scans: [scan("a", { target: { tab: JUNE, row: 3 } })],
      },
      ["a moved to (6) June Receipts / Kaufmuster_€25.60_09.06.2026.pdf", `a filed on ${JUNE} row 3`],
    ],
    [
      "a receipt of two pages, linked by its first page alone",
      {
        rows: { [JUNE]: [linked(FITS)] },
        scans: [scan("a", { parts: ["Scan b.pdf"] }), scan("b", { read: { ...READ, amount: "€3.00" } })],
      },
      ["a copy?"],
    ],
  ])("%s", async (_, given, expected) => {
    expect(await play(given, false)).toEqual(expected);
    expect(await play(given, true)).toEqual(expected);
  });
});

// A run that ended before its manifest was saved leaves just this, so nothing tells the two apart.
describe("a linked scan `file` could have put on that row is moved in the app, and only listed on the command line", () => {
  it.each<[string, Case, string, string]>([
    ["when it fits by the filing rule", { rows: { [JUNE]: [linked(FITS)] }, scans: [scan("a")] }, IN_JUNE, "a copy?"],
    [
      "when a person names the row",
      { rows: { [JUNE]: [linked(OTHER)] }, scans: [scan("a", { target: { tab: JUNE, row: 2 } })] },
      "a moved to (6) June Receipts / Kaufmuster_€99.00_20.06.2026.pdf",
      "a target-invalid",
    ],
  ])("%s", async (_, given, inApp, onCommandLine) => {
    expect(await play(given, true)).toEqual([inApp]);
    expect(await play(given, false)).toEqual([onCommandLine]);
  });
});
