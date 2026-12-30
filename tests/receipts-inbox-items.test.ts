// Which receipts become needs-attention items (#419). Each outcome comes from a real `runFile` on the fakes, so the
// planner is tested on what the run says, not on a copy of it. Made-up vendors, amounts and file IDs.

import { describe, expect, it } from "vitest";
import { headerRow } from "../src/sandbox/fakes/sheets";
import { type CalendarDate, parseDate } from "../src/shared/dates";
import { bankLineSubjects, findBankLine } from "../src/shared/items/bank-lines";
import { formatKey, type RowSubject } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import { EURO_MONEY } from "../src/shared/money";
import { parseMoneyFormat } from "../src/shared/program-format";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { undoneKey } from "../src/tools/receipts-inbox/auto-file";
import { planReceiptItems, type ReceiptItem, type ReceiptItemsInput } from "../src/tools/receipts-inbox/items";
import { type Manifest, validateManifest } from "../src/tools/receipts-inbox/manifest";
import { type InboxRunResult, type NeedsYouKind, runFile } from "../src/tools/receipts-inbox/run";
import {
  cell,
  FakeSheets,
  filledCell,
  type RowSpec,
  TEST_DRIVE,
  TEST_SHEET,
  YEAR_FOLDER,
} from "./amazon-receipts-fakes";
import { TEST_PROGRAM } from "./helpers/program";
import { FakeInboxDrive } from "./receipts-inbox-fakes";

const OCTOBER = "(10) October 2026";
const TODAY = parseDate("28.10.2026");
const PRODUCTION_DRIVE = { testFolder: null, isProduction: true, label: "PRODUCTION" };
const IBAN = "DE00123456789012345678";

const kind = (name: string): number => [...KINDS.values()].find((k) => k.name === name)!.number;
const NO_ROW = kind("Receipt With No Row");
const UNSURE = kind("Unsure Match");
const UNREAD = kind("Couldn't Read");
const TOO_LONG = kind("Waiting to Read Too Long");
const PERSONAL = kind("Personal Card?");

const READ = { vendor: "Example Bakery", amount: "€13.40", date: "21.10.2026", kind: "receipt", paidBy: "card" };
const BAKERY: RowSpec = { date: "22.10.2026", vendor: "Example Bakery", amount: "€13.40", category: "Groceries" };
const FILLED: RowSpec = { ...BAKERY, receipt: filledCell("on-the-row") };

type Entry = Record<string, unknown>;
const scan = (fileId: string, over: Entry = {}): Entry => ({
  fileId,
  driveName: `${fileId}.pdf`,
  md5: `md5-${fileId}`,
  localPath: `downloads/receipts-inbox/${fileId}.pdf`,
  status: "new",
  read: READ,
  ...over,
});
const manifestOf = (...entries: Entry[]): Manifest => validateManifest({ entries });

interface Setup {
  rows?: RowSpec[];
  scans?: Entry[];
  /** The scans in the inbox; every scan not filed yet unless said otherwise. */
  inbox?: string[];
  undone?: ReadonlySet<string>;
  dryRun?: boolean;
  production?: boolean;
  /** Whose inboxes the run reads; 2026's alone unless said otherwise. */
  years?: number[];
  /** What to change before the run. */
  before?: (w: { sheets: FakeSheets; drive: FakeInboxDrive; monthId: string; inboxId: string }) => void;
}

/** `runFile` on the fakes: an October tab with these rows, and these scans in 2026's inbox. */
async function filing(s: Setup = {}): Promise<{ result: InboxRunResult; sheets: FakeSheets }> {
  const scans = s.scans ?? [scan("scan-a")];
  const sheets = new FakeSheets({ [OCTOBER]: s.rows ?? [] });
  const drive = new FakeInboxDrive();
  const top = s.production ? [YEAR_FOLDER] : [YEAR_FOLDER, "TEST"];
  const inboxId = drive.addPath([...top, "Receipts inbox"]);
  const monthId = drive.addPath([...top, "(10) October Receipts"]);
  const inInbox = s.inbox ?? scans.filter((e) => e.status !== "filed").map((e) => String(e.fileId));
  for (const id of inInbox) {
    const e = scans.find((x) => x.fileId === id);
    drive.addScan(inboxId, id, String(e?.driveName ?? `${id}.pdf`), String(e?.md5 ?? `md5-${id}`));
  }
  s.before?.({ sheets, drive, monthId, inboxId });
  const result = await runFile(
    { sheets, drive, mergePdfs: async () => ({ pages: 2, md5: "md5-merged" }), log: () => {} },
    {
      dryRun: s.dryRun ?? s.production ?? false,
      manifest: manifestOf(...scans),
      aliases: parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
      program: TEST_PROGRAM,
      years: s.years ?? [2026],
      mergedDir: "downloads/receipts-inbox/merged",
      targets: { sheet: TEST_SHEET, drive: s.production ? PRODUCTION_DRIVE : TEST_DRIVE, production: false },
      ...(s.undone ? { undone: s.undone } : {}),
    },
  );
  return { result, sheets };
}

const planOf = (result: InboxRunResult, over: Partial<ReceiptItemsInput> = {}) =>
  planReceiptItems({
    result,
    unread: [],
    arrived: new Map(),
    open: [],
    today: TODAY,
    formats: TEST_PROGRAM,
    ...over,
  });
const plan = async (s: Setup = {}, over: Partial<ReceiptItemsInput> = {}) => planOf((await filing(s)).result, over);

/** A bank line of October, as an item names it. */
const line = (date: string, cents: number, place = 1): RowSubject => ({
  type: "row",
  tab: OCTOBER,
  date: parseDate(date),
  cents,
  place,
});
const item = (over: Partial<ReceiptItem>): ReceiptItem => ({
  kind: NO_ROW,
  fileId: "scan-a",
  month: { year: 2026, month: 10 },
  what: "Example Bakery, 21.10.2026, €13.40",
  waitFrom: null,
  reason: "waiting",
  lines: [],
  linesAs: "choice",
  message: null,
  ...over,
});

/** Same content as `scan-a`, filed earlier: the bank wrote the vendor its own way, and another row is open. */
const SAME_CONTENT: Setup = {
  rows: [
    { ...FILLED, vendor: "EB Filiale", receipt: filledCell("earlier") },
    { ...BAKERY, date: "23.10.2026" },
  ],
  before: ({ drive, monthId }) => drive.addScan(monthId, "earlier", "Example Bakery.pdf", "md5-scan-a"),
};

describe("planReceiptItems: the item each outcome gives", () => {
  it("waiting for the bank: Receipt With No Row, waiting from today", async () => {
    expect(await plan()).toEqual({ raise: [item({ reason: "waiting", waitFrom: TODAY })], settle: [] });
  });

  it("an older receipt waits from the day it came in, and any other from today", async () => {
    const came = parseDate("02.10.2026");
    const waits = async (date: string, arrived = new Map([["scan-a", came]])) =>
      (await plan({ scans: [scan("scan-a", { read: { ...READ, date } })] }, { arrived })).raise.map((r) => r.waitFrom);
    // Today is in October, so September is the last month.
    expect(await waits("31.08.2026")).toEqual([came]);
    expect(await waits("01.09.2026")).toEqual([TODAY]);
    expect(await waits("31.08.2026", new Map())).toEqual([TODAY]);
  });

  it("paid in cash: Receipt With No Row, marked cash, with no wait", async () => {
    const p = await plan({ rows: [BAKERY], scans: [scan("scan-a", { read: { ...READ, paidBy: "cash" } })] });
    expect(p).toEqual({ raise: [item({ reason: "cash", waitFrom: null })], settle: [] });
  });

  it("a possible copy: Receipt With No Row, naming the filled bank line", async () => {
    const p = await plan({ rows: [FILLED] });
    expect(p).toEqual({
      raise: [item({ reason: "copy?", linesAs: "copy", waitFrom: TODAY, lines: [line("22.10.2026", 1340)] })],
      settle: [],
    });
  });

  it("the same content already filed: Receipt With No Row, naming the filled bank line", async () => {
    const p = await plan(SAME_CONTENT);
    expect(p).toEqual({
      raise: [item({ reason: "duplicate", linesAs: "copy", waitFrom: TODAY, lines: [line("22.10.2026", 1340)] })],
      settle: [],
    });
  });

  it("the same content already filed as part of a combined receipt: names the combined file's bank line", async () => {
    const p = await plan({
      rows: [
        { ...FILLED, vendor: "EB Filiale", receipt: filledCell("combined") },
        { ...BAKERY, date: "23.10.2026" },
      ],
      before: ({ drive, monthId }) => {
        const page = drive.addScan(monthId, "earlier", "Example Bakery.pdf", "md5-scan-a");
        page.appProperties = { mergedInto: "combined" };
      },
    });
    expect(p.raise).toEqual([
      item({ reason: "duplicate", linesAs: "copy", waitFrom: TODAY, lines: [line("22.10.2026", 1340)] }),
    ]);
  });

  it("ambiguous: Unsure Match, with the bank lines to choose from, equal ones by their place", async () => {
    const p = await plan({ rows: [BAKERY, { ...BAKERY }, { ...BAKERY, date: "23.10.2026" }] });
    expect(p).toEqual({
      raise: [
        item({
          kind: UNSURE,
          reason: "ambiguous",
          lines: [line("22.10.2026", 1340, 1), line("22.10.2026", 1340, 2), line("23.10.2026", 1340)],
        }),
      ],
      settle: [],
    });
  });

  it("two receipts for one row: an Unsure Match each, both naming that row", async () => {
    const p = await plan({ rows: [BAKERY], scans: [scan("scan-a"), scan("scan-b")] });
    const clash: Partial<ReceiptItem> = { kind: UNSURE, reason: "clash", lines: [line("22.10.2026", 1340)] };
    expect(p).toEqual({ raise: [item(clash), item({ ...clash, fileId: "scan-b" })], settle: [] });
  });

  it("a possible tip: Unsure Match, naming the higher charge", async () => {
    const p = await plan({ rows: [{ ...BAKERY, amount: "€16.00" }] });
    expect(p.raise).toEqual([item({ kind: UNSURE, reason: "tip?", lines: [line("22.10.2026", 1600)] })]);
  });

  it("the vendor disagrees: Unsure Match, naming the row", async () => {
    const p = await plan({
      rows: [{ ...BAKERY, vendor: "Example Kiosk" }],
      scans: [scan("scan-a", { read: { ...READ, paidBy: "transfer" } })],
    });
    expect(p.raise).toEqual([item({ kind: UNSURE, reason: "vendor-disagrees", lines: [line("22.10.2026", 1340)] })]);
  });

  it("the named row isn't open: Unsure Match, with no bank line", async () => {
    const p = await plan({ rows: [FILLED], scans: [scan("scan-a", { target: { tab: OCTOBER, row: 2 } })] });
    expect(p.raise).toEqual([item({ kind: UNSURE, reason: "target-invalid" })]);
  });

  it("maybe a rescan: Unsure Match, naming the row that may hold it already", async () => {
    const p = await plan({ rows: [FILLED, { ...BAKERY, date: "23.10.2026" }] });
    expect(p.raise).toEqual([
      item({ kind: UNSURE, reason: "rescan?", linesAs: "copy", lines: [line("22.10.2026", 1340)] }),
    ]);
  });

  it("taken off by an undo: Unsure Match, naming the row it was on", async () => {
    const p = await plan({
      rows: [BAKERY],
      undone: new Set([undoneKey("scan-a", { tab: OCTOBER, rowIndex: 1 })]),
    });
    expect(p.raise).toEqual([item({ kind: UNSURE, reason: "undone", lines: [line("22.10.2026", 1340)] })]);
  });

  it("paid with a personal card: Personal Card?, with no wait and no bank line", async () => {
    const p = await plan({ rows: [BAKERY], scans: [scan("scan-a", { read: { ...READ, card: "1111" } })] });
    expect(p).toEqual({ raise: [item({ kind: PERSONAL, reason: "personal-card?" })], settle: [] });
  });

  it("unreadable: Couldn't Read, with the stored message", async () => {
    const p = await plan(
      { rows: [BAKERY], scans: [scan("scan-a", { read: { unreadable: "The total is cut off" } })] },
      { arrived: new Map([["scan-a", parseDate("22.10.2026")]]) },
    );
    expect(p).toEqual({
      raise: [
        item({
          kind: UNREAD,
          reason: "unreadable",
          what: "Scan from 22.10.2026",
          message: "The total is cut off",
        }),
      ],
      settle: [],
    });
  });

  it("filed: no item, the first time the scan is seen", async () => {
    const { result } = await filing({ rows: [BAKERY] });
    expect(result.filed).toHaveLength(1);
    expect(planOf(result)).toEqual({ raise: [], settle: [] });
  });

  it("filed: an open item is settled as Filed in a run, in a dry run too", async () => {
    for (const dryRun of [false, true]) {
      const p = await plan({ rows: [BAKERY], dryRun }, { open: [{ kind: NO_ROW, fileId: "scan-a" }] });
      expect(p).toEqual({ raise: [], settle: [{ kind: NO_ROW, fileId: "scan-a", how: "Filed in a run" }] });
    }
  });

  const NO_ITEM: [string, NeedsYouKind, Setup][] = [
    ["unread", "unread", { scans: [scan("scan-a", { read: null })] }],
    [
      "a page unread",
      "part-unread",
      { rows: [BAKERY], scans: [scan("scan-a", { parts: ["scan-b.pdf"] }), scan("scan-b", { read: null })] },
    ],
    [
      "not a PDF",
      "not-a-pdf",
      { scans: [], before: (w) => w.drive.addScan(w.inboxId, "scan-a", "scan-a.jpg", "md5-jpg", "image/jpeg") },
    ],
    ["a move error", "error", { rows: [BAKERY], before: (w) => void (w.drive.failMove = "scan-a") }],
    ["a sheet error", "error", { rows: [BAKERY], before: (w) => void (w.sheets.throwOnTab = OCTOBER) }],
    [
      "skipped by the sheet check",
      "sheet-skip",
      {
        rows: [BAKERY],
        // Somebody fills the Receipt cell between the run's two reads.
        before: (w) => {
          w.sheets.onRead = (_title, count, grid) => {
            if (count === 2) grid[1]![5] = filledCell("by-hand");
          };
        },
      },
    ],
  ];
  it.each(NO_ITEM)("%s: no item, and an open one is left as it is", async (_, outcome, setup) => {
    const { result } = await filing(setup);
    expect(result.needsYou.map((n) => n.kind)).toEqual([outcome]);
    expect(planOf(result, { open: [{ kind: UNSURE, fileId: "scan-a" }] })).toEqual({ raise: [], settle: [] });
    // With no open item as well: an item raised by mistake would else pass for the open one.
    expect(planOf(result)).toEqual({ raise: [], settle: [] });
  });
});

describe("planReceiptItems: an item already open", () => {
  it("isn't raised again for the same scan and kind, whatever its reason is now", async () => {
    const open = [{ kind: NO_ROW, fileId: "scan-a" }];
    expect(await plan({}, { open })).toEqual({ raise: [], settle: [] });
    expect(await plan({ rows: [FILLED] }, { open })).toEqual({ raise: [], settle: [] });
  });

  it("of another kind is settled as changed, and the new one raised, in one result", async () => {
    const p = await plan({ rows: [BAKERY, { ...BAKERY }] }, { open: [{ kind: NO_ROW, fileId: "scan-a" }] });
    expect(p.settle).toEqual([{ kind: NO_ROW, fileId: "scan-a", how: "Changed to Unsure Match" }]);
    expect(p.raise.map((i) => [i.kind, i.fileId])).toEqual([[UNSURE, "scan-a"]]);
  });

  it.each([
    ["Receipt With No Row", {}],
    ["Unsure Match", { rows: [{ ...BAKERY, amount: "€16.00" }] }],
    ["Couldn't Read", { scans: [scan("scan-a", { read: { unreadable: "Blank" } })] }],
    ["Personal Card?", { scans: [scan("scan-a", { read: { ...READ, card: "1111" } })] }],
  ] as [string, Setup][])("changes to %s by that kind's own name", async (name, setup) => {
    const from = name === "Unsure Match" ? PERSONAL : UNSURE;
    const p = await plan(setup, { open: [{ kind: from, fileId: "scan-a" }] });
    expect(p.settle).toEqual([{ kind: from, fileId: "scan-a", how: `Changed to ${name}` }]);
    expect(p.raise.map((i) => i.kind)).toEqual([kind(name)]);
  });

  it("leaves one item for a scan that had two", async () => {
    const open = [
      { kind: NO_ROW, fileId: "scan-a" },
      { kind: UNSURE, fileId: "scan-a" },
      { kind: UNSURE, fileId: "scan-a" },
    ];
    const p = await plan({ rows: [BAKERY, { ...BAKERY }] }, { open });
    expect(p).toEqual({
      raise: [],
      settle: [{ kind: NO_ROW, fileId: "scan-a", how: "Changed to Unsure Match" }],
    });
    const filed = await plan({ rows: [BAKERY] }, { open });
    expect(filed.settle.map((s) => s.kind)).toEqual([NO_ROW, UNSURE]);
  });

  it("whose scan left the inbox is settled as No longer in the inbox, known to the run or not", async () => {
    const open = [
      { kind: UNSURE, fileId: "scan-b" },
      { kind: UNREAD, fileId: "never-pulled" },
    ];
    const gone = open.map((o) => ({ ...o, how: "No longer in the inbox" }));
    // On the production Drive target such a scan is an error; on the test folder it is only counted.
    for (const production of [false, true]) {
      const p = await plan({ scans: [scan("scan-a"), scan("scan-b")], inbox: ["scan-a"], production }, { open });
      expect(p.settle).toEqual(gone);
      expect(p.raise.map((i) => i.fileId)).toEqual(["scan-a"]);
    }
  });

  it("whose scan an earlier run filed is settled as Filed in a run", async () => {
    const filed = { tab: OCTOBER, row: 2, name: "Example Bakery.pdf" };
    const p = await plan(
      { rows: [FILLED], scans: [scan("scan-a", { status: "filed", filed })] },
      { open: [{ kind: NO_ROW, fileId: "scan-a" }] },
    );
    expect(p.settle).toEqual([{ kind: NO_ROW, fileId: "scan-a", how: "Filed in a run" }]);
  });

  it("stays open while its scan is in either inbox of a run that reads two, and is settled once it's in neither", async () => {
    for (const production of [false, true]) {
      const { result } = await filing({
        years: [2027, 2026],
        production,
        scans: [scan("last-year"), scan("this-year"), scan("gone")],
        inbox: ["last-year"],
        before: ({ drive }) => {
          const top = ["2027 Demo Finances", ...(production ? [] : ["TEST"])];
          drive.addScan(drive.addPath([...top, "Receipts inbox"]), "this-year", "this-year.pdf", "md5-this-year");
        },
      });
      expect(result.inbox).toEqual(["this-year", "last-year"]);
      expect(planOf(result).raise.map((i) => i.fileId)).toEqual(["last-year", "this-year"]);
      const open = ["last-year", "this-year", "gone"].map((fileId) => ({ kind: NO_ROW, fileId }));
      expect(planOf(result, { open })).toEqual({
        raise: [],
        settle: [{ kind: NO_ROW, fileId: "gone", how: "No longer in the inbox" }],
      });
    }
  });

  it("is left as it is while its scan is unread and still there, and an unread scan gives no item", async () => {
    const scans = [scan("scan-a", { read: { unreadable: "Blank" } }), scan("scan-b", { read: null })];
    const p = await plan({ scans }, { unread: ["scan-a", "scan-b"], open: [{ kind: UNSURE, fileId: "scan-b" }] });
    expect(p).toEqual({ raise: [], settle: [] });
  });

  it("whose scan left the inbox unread is settled as No longer in the inbox", async () => {
    const setup = { scans: [scan("scan-a"), scan("scan-b", { read: null })], inbox: ["scan-a"] };
    const p = await plan(setup, { unread: ["scan-b"], open: [{ kind: UNSURE, fileId: "scan-b" }] });
    expect(p.settle).toEqual([{ kind: UNSURE, fileId: "scan-b", how: "No longer in the inbox" }]);
  });

  it("whose filed scan is back in the inbox is settled as filed", async () => {
    const filed = { tab: OCTOBER, row: 2, name: "x.pdf" };
    const setup = { scans: [scan("scan-a", { status: "filed", filed })], inbox: ["scan-a"] };
    const p = await plan(setup, { open: [{ kind: NO_ROW, fileId: "scan-a" }] });
    expect(p).toEqual({ raise: [], settle: [{ kind: NO_ROW, fileId: "scan-a", how: "Filed in a run" }] });
  });

  it("whose scan a person set aside is settled, though the scan is unread", async () => {
    const scans = [scan("scan-a", { read: null, discarded: "Not for the sheet" })];
    const p = await plan({ scans }, { unread: ["scan-a"], open: [{ kind: NO_ROW, fileId: "scan-a" }] });
    expect(p).toEqual({ raise: [], settle: [{ kind: NO_ROW, fileId: "scan-a", how: "Set aside by hand" }] });
  });

  it("whose scan is still in the inbox but set aside by hand is settled", async () => {
    const scans = [
      scan("scan-a", { discarded: "Not for the sheet" }),
      scan("scan-b", { duplicateOf: "scan-c.pdf" }),
      scan("scan-c"),
    ];
    const open = ["scan-a", "scan-b"].map((fileId) => ({ kind: NO_ROW, fileId }));
    expect((await plan({ scans }, { open })).settle).toEqual(open.map((o) => ({ ...o, how: "Set aside by hand" })));
  });

  it("whose scan is now a page of another receipt is settled, and as filed once that receipt files", async () => {
    const scans = [scan("scan-a", { parts: ["scan-b.pdf"] }), scan("scan-b")];
    const open = [
      { kind: NO_ROW, fileId: "scan-a" },
      { kind: NO_ROW, fileId: "scan-b" },
    ];
    expect((await plan({ scans }, { open })).settle).toEqual([{ ...open[1], how: "Joined to another scan" }]);
    expect((await plan({ scans, rows: [BAKERY] }, { open })).settle).toEqual(
      open.map((o) => ({ ...o, how: "Filed in a run" })),
    );
  });

  it("stays open when its scan's own move failed, though the rest of its receipt was filed", async () => {
    const scans = [scan("scan-a", { parts: ["scan-b.pdf"] }), scan("scan-b")];
    const { result } = await filing({ rows: [BAKERY], scans, before: (w) => void (w.drive.failMove = "scan-a") });
    expect(result.filed.map((f) => f.fileId)).toEqual(["scan-a"]);
    const open = ["scan-a", "scan-b"].map((fileId) => ({ kind: NO_ROW, fileId }));
    expect(planOf(result, { open }).settle).toEqual([{ ...open[1], how: "Filed in a run" }]);
  });

  it("whose scan is a page of another receipt is settled as joined, though its own move failed", async () => {
    const scans = [scan("scan-a", { parts: ["scan-b.pdf"] }), scan("scan-b")];
    const { result } = await filing({ rows: [BAKERY], scans, before: (w) => void (w.drive.failMove = "scan-b") });
    expect(result.needsYou.map((n) => [n.kind, n.fileId])).toEqual([["error", "scan-b"]]);
    const open = [{ kind: NO_ROW, fileId: "scan-b" }];
    expect(planOf(result, { open }).settle).toEqual([{ ...open[0], how: "Joined to another scan" }]);
  });

  it("of a kind another planner looks after is left alone", async () => {
    const open = [
      { kind: TOO_LONG, fileId: "scan-a" },
      { kind: 11, fileId: "gone" },
    ];
    expect((await plan({ rows: [BAKERY] }, { open })).settle).toEqual([]);
  });
});

describe("planReceiptItems: what an item says", () => {
  it("knows two scans with one Drive name apart", async () => {
    const twins = [
      scan("scan-a", { driveName: "Scan.pdf" }),
      scan("scan-b", { driveName: "Scan.pdf", read: { ...READ, vendor: "Example Books" } }),
    ];
    const p = await plan({ scans: twins }, { open: [{ kind: NO_ROW, fileId: "scan-a" }] });
    expect(p.raise.map((i) => [i.fileId, i.what])).toEqual([["scan-b", "Example Books, 21.10.2026, €13.40"]]);
    expect(p.settle).toEqual([]);
  });

  it("is in the program's own date and money formats", async () => {
    const formats = { dateFormat: "YYYY-MM-DD", moneyFormat: parseMoneyFormat("1.234,56 €")! } as const;
    const scans = [
      scan("scan-a", { read: { ...READ, amount: "€1,027.30" } }),
      scan("scan-b", { read: { unreadable: "x" } }),
    ];
    const p = await plan({ scans }, { formats, arrived: new Map([["scan-b", parseDate("22.10.2026")]]) });
    expect(p.raise.map((i) => i.what)).toEqual(["Example Bakery, 2026-10-21, 1.027,30 €", "Scan from 2026-10-22"]);
  });

  it("has the receipt date's month, else the arrival day's, else none", async () => {
    const scans = [
      scan("scan-a", { read: { ...READ, date: "30.09.2026" } }),
      scan("scan-b", { read: { unreadable: "x" } }),
      scan("scan-c", { read: { unreadable: "x" } }),
    ];
    const arrived = new Map<string, CalendarDate>([
      ["scan-a", parseDate("02.11.2026")],
      ["scan-b", parseDate("02.11.2026")],
    ]);
    const p = await plan({ scans }, { arrived });
    expect(p.raise.map((i) => [i.month, i.what])).toEqual([
      [{ year: 2026, month: 9 }, "Example Bakery, 30.09.2026, €13.40"],
      [{ year: 2026, month: 11 }, "Scan from 02.11.2026"],
      [null, "Scan"],
    ]);
  });

  it("names bank lines that lead back to their rows, and never holds a row number", async () => {
    // The rows start at 737, so a row number (or its 0-based index) can't be mistaken for part of a date or an amount.
    const filler = Array.from({ length: 735 }, (): RowSpec => ({
      date: "01.10.2026",
      vendor: "Muster",
      amount: "€1.00",
    }));
    const rows = [...filler, BAKERY, { ...BAKERY }, { ...BAKERY, amount: "€16.00", vendor: "Example Cafe" }];
    const scans = [
      scan("scan-a"),
      scan("scan-b", { read: { ...READ, vendor: "Example Cafe", amount: "€15.00" } }),
      scan("scan-c", { target: { tab: OCTOBER, row: 9_999 } }),
    ];
    const { result, sheets } = await filing({ rows, scans });
    const { raise } = planOf(result);
    expect(raise.map((i) => i.reason)).toEqual(["ambiguous", "tip?", "target-invalid"]);

    const cells = await sheets.readCells(OCTOBER);
    const found = raise.flatMap((i) => i.lines.map((l) => findBankLine(l, OCTOBER, cells, EURO_MONEY)));
    expect(found).toEqual([737, 738, 739]);
    expect(JSON.stringify(raise)).not.toMatch(/73[6-9]|9999|9998/);
  });

  it("counts a line's place among every bank line, one with no vendor and an Amazon one included", async () => {
    const { result, sheets } = await filing({
      rows: [{ ...BAKERY, vendor: "" }, { ...BAKERY, vendor: "Amazon" }, BAKERY, { ...BAKERY }],
    });
    const [only] = planOf(result).raise;
    expect(only!.lines.map((l) => l.place)).toEqual([3, 4]);
    const subjects = bankLineSubjects(OCTOBER, await sheets.readCells(OCTOBER), EURO_MONEY);
    expect(only!.lines).toEqual(subjects.slice(2).map((s) => s.subject));
  });

  it("holds no bank identifier and none of a card's digits", async () => {
    const scans = [
      scan("scan-a", { read: { ...READ, vendor: `Example ${IBAN}`, note: `Card 5678 ${IBAN}`, card: "5678" } }),
      scan("scan-b", { read: { ...READ, vendor: "Example Cafe 1111", card: "1111" } }),
      scan("scan-e", { read: { ...READ, vendor: "Example Visa ending 4321" } }),
      scan("scan-f", { read: { ...READ, vendor: "Example Amex ···· 4321" } }),
      scan("scan-g", { read: { ...READ, vendor: "Example Diners 2031" } }),
      scan("scan-c", { read: { unreadable: `${IBAN} hides the total. Card ending in 4321, or **** 4321` } }),
      scan("scan-d", { read: { unreadable: "Kreditkarte: xxxx4321, dated 2026, total 1234.50 or 1284.50" } }),
    ];
    const { raise } = await plan({ scans });
    expect(raise.map((i) => [i.what, i.message])).toEqual([
      ["Example …, 21.10.2026, €13.40", null],
      ["Example Cafe …, 21.10.2026, €13.40", null],
      ["Example Visa ending …, 21.10.2026, €13.40", null],
      ["Example Amex ···· …, 21.10.2026, €13.40", null],
      ["Example Diners …, 21.10.2026, €13.40", null],
      ["Scan", "… hides the total. Card ending in …, or **** …"],
      ["Scan", "Kreditkarte: xxxx…, dated …, total 1234.50 or 1284.50"],
    ]);
    expect(JSON.stringify(raise)).not.toMatch(/DE00|4321|5678|1111|2031/);
  });

  const MESSAGES: [string, string, string][] = [
    // Four digits standing alone go, whatever the words around them.
    ["a card number", "The card number ending in 4321 hides the total", "The card number ending in … hides the total"],
    ["Kreditkarte", "Kreditkarte mit der Endung 4321, Betrag fehlt", "Kreditkarte mit der Endung …, Betrag fehlt"],
    ["Visa ending", "Paid by Visa ending 4321, total cut off", "Paid by Visa ending …, total cut off"],
    ["a VISA slip", "Total cut off on the VISA slip ending 4321", "Total cut off on the VISA slip ending …"],
    [
      "Mastercard, a sentence earlier",
      "Paid by Mastercard. Total torn off; the last four digits are 4321",
      "Paid by Mastercard. Total torn off; the last four digits are …",
    ],
    ["VISA ending in", "VISA ending in 4321, the total is faded", "VISA ending in …, the total is faded"],
    ["a masked Amex", "Amex ···· 4321, no total shown", "Amex ···· …, no total shown"],
    ["no card word", "Only 4321 can be read", "Only … can be read"],
    ["two runs, glued to letters", "Total faded, 5678 and no.4321a", "Total faded, … and no.…a"],
    // A year goes too: nothing tells it from a card that ends like one, and no list of card words is complete.
    ["a year", "Dated October 2026, the total is cut off", "Dated October …, the total is cut off"],
    ["Diners Club, like a year", "Diners Club ends 2031", "Diners Club ends …"],
    ["V PAY, like a year", "V PAY 2031, no total", "V PAY …, no total"],
    ["a card ending like a year", "Visa ending 2031, total cut off", "Visa ending …, total cut off"],
    ["a masked one like a year", "**** 2031, total cut off", "**** …, total cut off"],
    ["American Express, like a year", "American Express 2031, no total", "American Express …, no total"],
    ["a year out of range", "Founded 1987, the total is cut off", "Founded …, the total is cut off"],
    // A date or an amount stays, also beside a card's digits.
    ["dates", "Visa 4321 on 21.10.2026 or 2026-10-22", "Visa … on 21.10.2026 or 2026-10-22"],
    ["dates with slashes", "Card 4321, 21/10/2026 or 10/21/2026", "Card …, 21/10/2026 or 10/21/2026"],
    ["amounts with cents", "Card 4321: 2222.20 or 3333,30 €", "Card …: 2222.20 or 3333,30 €"],
    ["whole amounts", "Card 4321: €2222, 3333 € or EUR 4444", "Card …: €2222, 3333 € or EUR 4444"],
    ["an amount after the digits", "Visa 4321 €13.40", "Visa … €13.40"],
    ["an amount before the digits", "13.40 € 4321 Visa", "13.40 € … Visa"],
    ["digits run into a date", "Visa 4321.10.2026 or 43.21.2026", "Visa ….10.… or 43.21.…"],
  ];
  it.each(MESSAGES)("a couldn't-read message holds no card's digits: %s", async (_, unreadable, shown) => {
    const { raise } = await plan({ scans: [scan("scan-a", { read: { unreadable } })] });
    expect(raise.map((i) => i.message)).toEqual([shown]);
  });

  it("makes a key of the item's kind, with its scan as the subject", async () => {
    const { raise } = await plan({ rows: [BAKERY, { ...BAKERY }] });
    const keys = raise.map((i) =>
      formatKey({ kind: i.kind, subject: { type: "file", fileId: i.fileId }, fingerprint: null }),
    );
    expect(keys).toEqual(["3/file:scan-a"]);
  });

  it("is the same every time for the same input, and changes nothing in it", async () => {
    const { result } = await filing({
      rows: [FILLED, BAKERY],
      scans: [scan("scan-a"), scan("scan-b", { read: { unreadable: "x" } }), scan("scan-c", { read: null })],
    });
    const input: ReceiptItemsInput = {
      result,
      unread: ["scan-c"],
      arrived: new Map([["scan-b", TODAY]]),
      open: [
        { kind: NO_ROW, fileId: "scan-a" },
        { kind: NO_ROW, fileId: "gone" },
      ],
      today: TODAY,
      formats: TEST_PROGRAM,
    };
    const before = structuredClone(input);
    const first = planReceiptItems(input);
    expect(first.raise).toHaveLength(2);
    expect(first.settle).toHaveLength(2);
    expect(planReceiptItems(input)).toEqual(first);
    expect(planReceiptItems(structuredClone(input))).toEqual(first);
    expect(input).toEqual(before);
  });
});

describe("runFile: what it says of each scan for the items", () => {
  it("gives each outcome its scan's file ID, and what is in the inbox", async () => {
    const { result } = await filing({
      rows: [BAKERY],
      scans: [
        scan("scan-a"),
        scan("scan-b", { read: { ...READ, vendor: "Example Books", amount: "€5.00" } }),
        scan("scan-c", { read: { ...READ, paidBy: "cash" } }),
        scan("scan-d", { read: null }),
      ],
    });
    expect(result.filed.map((f) => f.fileId)).toEqual(["scan-a"]);
    expect(result.waiting.map((w) => w.fileId)).toEqual(["scan-b"]);
    expect(result.cash.map((c) => c.fileId)).toEqual(["scan-c"]);
    expect(result.needsYou.map((n) => n.fileId)).toEqual(["scan-d"]);
    expect(result.inbox).toEqual(["scan-a", "scan-b", "scan-c", "scan-d"]);
  });

  it("names a duplicate's bank line apart from its candidates, so the report reads as before", async () => {
    const { result } = await filing(SAME_CONTENT);
    expect(result.needsYou).toEqual([
      expect.objectContaining({ kind: "duplicate", candidates: [], lines: [line("22.10.2026", 1340)] }),
    ]);
  });

  it("files as before beside a month tab with words of the header in a block above it", async () => {
    const block = ["Date", "Report", "Amount"].map((text) => cell(text));
    const { result } = await filing({
      rows: [BAKERY],
      before: (w) => void w.sheets.addTab("(11) November 2026", [block, headerRow()]),
    });
    expect([result.filed.map((f) => f.fileId), result.needsYou]).toEqual([["scan-a"], []]);
  });

  it("names no bank line for a duplicate no Receipt cell points at", async () => {
    const { result } = await filing({ ...SAME_CONTENT, rows: [{ ...BAKERY, date: "23.10.2026" }] });
    expect(result.needsYou.map((n) => [n.kind, n.lines])).toEqual([["duplicate", []]]);
    expect(planOf(result).raise).toEqual([item({ reason: "duplicate", linesAs: "copy", waitFrom: TODAY })]);
  });
});
