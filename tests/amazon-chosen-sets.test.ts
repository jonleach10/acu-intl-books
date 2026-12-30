// Filing one chosen option of an Amazon proposal: planChosenSets turns it into documents and rows, and fileProposals
// stores and writes them exactly as a command-line run files the same invoices. A choice can be minutes old, so the
// tests cover a row filled meanwhile, a file an earlier filing uploaded, the same choice sent twice, and invoices
// whose local file has gone. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { formatMoney } from "../src/shared/money";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import type { AmazonTransaction } from "../src/tools/amazon-receipts/amazon/transactions";
import {
  type Choice,
  type ChosenOption,
  OptionRefusedError,
  planChosenSets,
} from "../src/tools/amazon-receipts/chosen-sets";
import type { DocumentItems } from "../src/tools/amazon-receipts/invoices/items";
import {
  type AmazonRun,
  fileProposals,
  type FilingProposal,
  type LoadedDocument,
  runAmazonReceipts,
} from "../src/tools/amazon-receipts/run";
import type { AmazonSheetRow } from "../src/tools/amazon-receipts/sheet-rows";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { amazonDocKey } from "../src/tools/amazon-receipts/upload";
import {
  AUGUST,
  cell,
  d,
  FakeAmazon,
  filledCell,
  folderPath,
  inv,
  JULY,
  O1,
  O2,
  O3,
  type RowSpec,
  sheetRow,
  TEST_DRIVE,
  tx,
} from "./amazon-receipts-fakes";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { forAllAsync, type Gen } from "./helpers/property";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const NAMES = { vendorName: "Amazon", folderPath };

function row(o: Partial<AmazonSheetRow> = {}): AmazonSheetRow {
  return {
    tab: JULY,
    rowIndex: 1,
    tabYear: 2026,
    tabMonth: 7,
    date: d(8),
    amountCents: 3615,
    category: "",
    hasReceipt: false,
    orderId: null,
    dateText: "08.07.2026",
    amountText: "€36.15",
    receiptFileId: null,
    ...o,
  };
}

/** A row of the sheet, with its Reference. */
type Line = RowSpec & { reference?: string };
const line = (o: Line): ReturnType<typeof sheetRow> => [...sheetRow(o), cell(o.reference ?? "")];

/** A charge of an option, with the invoices chosen for it: it pays their orders, or `orderIds`. */
function chosen(
  of: AmazonSheetRow,
  invoices: LoadedDocument[],
  open = true,
  orderIds = [...new Set([O1, ...invoices.map((i) => i.orderId)])],
): ChosenOption["charges"][number] {
  return { row: of, transaction: tx({ cents: of.amountCents, orderIds }), open, invoices };
}

/** The plan of an option made by hand, whose group has the option's invoices and `more`. */
const planOf = (
  charges: ChosenOption["charges"],
  more: LoadedDocument[] = [],
  receipts: Choice["receipts"] = new Map(),
) =>
  planChosenSets({ option: { charges }, invoices: [...charges.flatMap((c) => c.invoices), ...more], receipts }, NAMES);

/** The test copy on the logged fakes, with every document's PDF on the fake disk. */
async function world(rows: Line[], orders: Record<string, LoadedDocument[]>, transactions: AmazonTransaction[]) {
  const amazon = new FakeAmazon();
  amazon.transactions = transactions;
  for (const [id, documents] of Object.entries(orders)) amazon.orders.set(id, documents);
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON, amazon });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  const sheet = fakes.sheet(FINANCE.id);
  for (const tab of [JULY, AUGUST]) {
    const month = tab === JULY ? "07" : "08";
    const mine = rows.filter((r) => (r.date ?? "08.07.2026").slice(3, 5) === month);
    await sheet.addMonth(tab, mine.map(line));
  }
  for (const doc of Object.values(orders).flat())
    if (doc.localPath) fakes.disk.writeFileSync(doc.localPath, new TextEncoder().encode(`%PDF ${doc.id}`));
  const logged = withLog(fakes, demoContext(tool, { why: "Attach Amazon receipts" }));
  const lines: string[] = [];
  const ports = async () => ({
    sheets: await logged.openSheets(FINANCE),
    drive: await logged.openDrive(),
    merge: fakes.mergePdfs,
    log: (line: string) => void lines.push(line),
    keys: logged,
    hasFile: async (path: string) => fakes.disk.files.has(path),
  });
  const targets = { sheet: FINANCE, drive: TEST_DRIVE, production: false };
  const options = { ...NAMES, dryRun: false, targets, downloads: "/demo/downloads" };
  return {
    fakes,
    sheet,
    run: async (): Promise<AmazonRun> =>
      runAmazonReceipts({ ...(await ports()), amazon }, { ...options, windowDays: 3, tab: null, since: null }),
    file: async (proposals: readonly FilingProposal[], over: Partial<typeof options> = {}) =>
      fileProposals(await ports(), proposals, { ...options, ...over }),
    /** The log's rows for the changes made: not the run rows, nor the log made. */
    changes: async () =>
      (await logRows(fakes, toolFolder)).filter((r) => !["run started", "run finished", "log made"].includes(r.Kind!)),
  };
}

type World = Awaited<ReturnType<typeof world>>;

/** The nth option of one of the run's groups, the first unless told, with what the receipts on its rows are. */
function choiceOf(result: AmazonRun, n = 0, receipts: Choice["receipts"] = new Map(), group = 0): Choice {
  const { outcome, invoices } = result.proposedCombinations[group]!;
  if (outcome.kind !== "proposal") throw new Error(`No proposal: ${outcome.kind}`);
  return { option: outcome.options[n]!, invoices, receipts };
}

/** Each Drive file's tag, as a caller reads it for the receipts on a group's rows. */
const tagsIn = (w: World): Choice["receipts"] =>
  new Map(w.fakes.drive.files.map((f) => [f.id, f.appProperties.amazonDocKey ?? null]));

/** The rows of July that link a receipt: the row's number in the sheet, and the file. */
const receiptsOn = (w: World): [number, string][] =>
  w.sheet.tab(JULY).grid.flatMap((r, i): [number, string][] => r[5]!.chipUris.map((uri) => [i + 1, uri]));

/** What is in Drive, on the sheet and in the log. */
async function left(w: World) {
  return {
    folders: w.fakes.drive.folders.map((f) => f.name),
    files: w.fakes.drive.files
      .filter((f) => f.appProperties.amazonDocKey)
      .map((f) => ({
        id: f.id,
        name: f.name,
        folder: w.fakes.drive.folderName(f.folderId),
        key: f.appProperties.amazonDocKey,
        md5: f.md5Checksum,
      })),
    grids: w.sheet.tabs.map((t) => [t.title, t.grid]),
    log: await w.changes(),
  };
}

const items = (cents: number, name: string): DocumentItems => ({
  items: [{ name, quantity: 1, grossCents: cents }],
  discountCents: 0,
});

describe("planChosenSets", () => {
  it("makes several invoices one combined document, with the name and the key a run gives the same set", async () => {
    const parts = [inv(O1, "b", 2615), inv(O1, "a", 1000)];
    const w = await world([{ amount: "€36.15" }], { [O1]: parts }, [tx({ cents: 3615 })]);
    const filled = (await w.run()).filled[0]!;

    const [planned, ...more] = planOf([chosen(row(), parts)]);

    expect(more).toEqual([]);
    expect(planned).toMatchObject({
      key: filled.docKey,
      baseName: filled.file.name,
      folderPath: folderPath(2026, 7),
      case: "combined",
      flag: null,
      charges: 1,
      parts: 2,
      document: { orderId: O1, totalCents: 3615, localPath: null },
    });
    expect(planned!.baseName).toBe("Amazon_€36.15_08.07.2026 (combined 2).pdf");
    expect(planned!.unmerged!.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("gives a set the same key whatever order its invoices come in", () => {
    const [a, b, c] = [inv(O1, "a", 1000), inv(O2, "b", 2000), inv(O1, "c", 615)];
    const key = (set: LoadedDocument[], cents: number) => planOf([chosen(row({ amountCents: cents }), set)])[0]!.key;
    expect(key([c, a, b], 3615)).toBe(key([a, b, c], 3615));
    expect(key([a, b], 3000)).not.toBe(key([a, b, c], 3615));
  });

  it("gives an invoice listed under several orders the ID a run gives, whatever the order of the rows", async () => {
    // One PDF is listed under all three orders. The €20.00 charge pays the first two, the €15.00 one the last two.
    const bundle = (orderId: string) => inv(orderId, "bundle", 2000);
    const orders = {
      [O1]: [bundle(O1), inv(O1, "x1", 5)],
      [O2]: [bundle(O2), inv(O2, "x2", 2000), inv(O2, "x4", 1500)],
      [O3]: [bundle(O3), inv(O3, "x5", 1500)],
    };
    const small = tx({ cents: 1500, orderIds: [O3, O2] });
    const large = tx({ cents: 2000, orderIds: [O2, O1] });
    const rows: Line[] = [
      { amount: "€15.00", reference: O3 },
      { amount: "€20.00", reference: O1 },
    ];
    const keys = async (lines: Line[]) => {
      const result = await (await world(lines, orders, [small, large])).run();
      const { outcome } = result.proposedCombinations[0]!;
      if (outcome.kind !== "proposal") throw new Error(outcome.kind);
      return outcome.options.flatMap((_, n) => planChosenSets(choiceOf(result, n), NAMES).map((p) => p.key)).sort();
    };
    const alone = await world([rows[1]!], { [O1]: [bundle(O1)], [O2]: [bundle(O2)] }, [large]);

    const planned = await keys(rows);
    expect(await keys([...rows].reverse())).toEqual(planned);
    expect((await alone.run()).filled.map((f) => f.docKey)).toEqual([amazonDocKey(O1, "bundle")]);
    expect(planned).toContain(amazonDocKey(O1, "bundle"));
    expect(planned).not.toContain(amazonDocKey(O2, "bundle"));
  });

  it("files the copy under the smallest order ID the charge pays, whichever copy the option or the group names first", () => {
    const [one, two, three] = [O1, O2, O3].map((o) => inv(o, "bundle", 3615));
    const keys = (orderIds: string[], named: LoadedDocument, others: LoadedDocument[]) =>
      planOf([chosen(row(), [named], true, orderIds)], others).map((p) => [p.key, p.document.localPath]);
    expect(keys([O2, O1], two!, [three!, one!])).toEqual([[amazonDocKey(O1, "bundle"), one!.localPath]]);
    // The option can name a copy of another charge's order, as the rule works with one copy for the whole group.
    expect(keys([O3, O2], one!, [three!, two!])).toEqual([[amazonDocKey(O2, "bundle"), two!.localPath]]);
    expect(() => keys([O3], one!, [two!])).toThrow(/no order of the charge lists/);
  });

  it("leaves one invoice for one charge as that invoice", () => {
    const only = inv(O1, "a", 3615, "invoice", items(3615, "Kabel"));
    const [planned] = planOf([chosen(row(), [only])]);
    expect(planned).toEqual({
      row: row(),
      document: only,
      key: amazonDocKey(O1, "a"),
      baseName: "Amazon_€36.15_08.07.2026.pdf",
      folderPath: folderPath(2026, 7),
      case: "unique",
      flag: null,
      charges: 1,
      rowName: { orderId: null, alike: 1, sharing: 1 },
    });
  });

  it("names one invoice for several charges with its total and their earliest date, in that month's folder", () => {
    const shared = inv(O1, "s", 3500);
    const july = row({ rowIndex: 3, date: d(31), amountCents: 1500 });
    const august = row({ tab: AUGUST, tabMonth: 8, date: d(2, 8), amountCents: 2000 });
    // The later charge first: the name never depends on the order.
    const planned = planOf([chosen(august, [shared]), chosen(july, [shared])]);
    expect(planned.map((p) => [p.row, p.key, p.baseName, p.folderPath, p.case, p.charges])).toEqual(
      [august, july].map((r) => [
        r,
        amazonDocKey(O1, "s"),
        "Amazon_€35.00_31.07.2026.pdf",
        folderPath(2026, 7),
        "shared-invoice",
        2,
      ]),
    );
    // Each tab is checked alone when it is written, so each row counts only the rows of its own.
    expect(planned.map((p) => p.rowName!.sharing)).toEqual([1, 1]);
    const near = row({ rowIndex: 4, date: d(30), amountCents: 2000 });
    expect(planOf([chosen(near, [shared]), chosen(july, [shared])]).map((p) => p.rowName!.sharing)).toEqual([2, 2]);
  });

  it("gives a charge that already has a receipt nothing, but still names a shared invoice over it", () => {
    const shared = inv(O1, "s", 3500);
    const filled = row({ date: d(3), amountCents: 1500, hasReceipt: true });
    const open = row({ rowIndex: 2, date: d(9), amountCents: 2000 });
    const planned = planOf([chosen(filled, [shared], false), chosen(open, [shared])]);
    expect(planned.map((p) => [p.row, p.baseName, p.charges])).toEqual([[open, "Amazon_€35.00_03.07.2026.pdf", 2]]);
  });

  it("gives nothing to a charge whose row is marked open but shows a receipt", () => {
    expect(planOf([chosen(row({ hasReceipt: true }), [inv(O1, "a", 3615)])])).toEqual([]);
  });

  it("gives nothing to a charge the run didn't cover, such as one outside its tab, though its row is empty", () => {
    expect(planOf([chosen(row(), [inv(O1, "a", 3615)], false)])).toEqual([]);
  });

  /** The sentence the plan refuses with. */
  const refusal = (plan: () => unknown): string => {
    try {
      plan();
    } catch (err) {
      if (err instanceof OptionRefusedError) return err.message;
      throw err;
    }
    return "not refused";
  };

  it("refuses an option whose invoices don't add up to its charge, one invoice or several", () => {
    const refused = (set: LoadedDocument[]) => refusal(() => planOf([chosen(row(), set)]));
    const [a, b] = [inv(O1, "a", 1), inv(O1, "b", 2)];
    expect(refused([a, b])).toBe(
      "The invoices of this option come to €0.03, not the €36.15 charged on 08.07.2026, so it can't be filed.",
    );
    expect(refused([inv(O1, "a", 3614)])).toMatch(/come to €36\.14, not the €36\.15/);
    expect(refused([inv(O1, "a", 3615), inv(O1, "b", 1)])).toMatch(/come to €36\.16/);
    expect(refused([inv(O1, "a", 3615), inv(O1, "x", null)])).toMatch(/total that can't be read/);
    expect(refused([inv(O1, "x", null)])).toMatch(/total that can't be read/);
    expect(refused([])).toMatch(/no invoice/);
    expect(refused([inv(O1, "a", 1000), inv(O1, "b", 2615)])).toBe("not refused");
  });

  it("takes an invoice shared by charges that don't add up to it, and refuses one that is also in another set", () => {
    const [s, a] = [inv(O1, "s", 3600), inv(O1, "a", 400)];
    const first = row({ rowIndex: 1, amountCents: 1500 });
    const second = row({ rowIndex: 2, date: d(9), amountCents: 2000 });
    const both = planOf([chosen(first, [s]), chosen(second, [s])]);
    expect(both.map((p) => [p.baseName, p.charges])).toEqual([
      ["Amazon_€36.00_08.07.2026.pdf", 2],
      ["Amazon_€36.00_08.07.2026.pdf", 2],
    ]);

    // A name holds the total, so one of zero can't be filed.
    const zero = inv(O1, "z", 0);
    expect(refusal(() => planOf([chosen(first, [zero]), chosen(second, [zero])]))).toBe(
      "The total of an invoice shared by several charges is €0.00.",
    );

    // Each charge's own sum is right, but the invoice would pay for both.
    const alone = row({ rowIndex: 1, amountCents: 3600 });
    const joined = row({ rowIndex: 2, date: d(9), amountCents: 4000 });
    expect(refusal(() => planOf([chosen(alone, [s]), chosen(joined, [s, a])]))).toMatch(/on two charges/);
  });

  it("refuses an option that gives an open charge an invoice another charge's receipt holds, by another option", () => {
    const [a, b, c, e, f] = [2130, 4680, 3760, 3050, 1980].map((cents, n) => inv(O1, "abcef"[n]!, cents));
    const filled = row({ amountCents: 6810, hasReceipt: true, receiptFileId: "file-1" });
    const open = row({ rowIndex: 2, date: d(9), amountCents: 8790 });
    const one = [chosen(filled, [a!, b!], false), chosen(open, [c!, e!, f!])];
    const other = [chosen(filled, [c!, e!], false), chosen(open, [a!, b!, f!])];
    const [first] = planOf([chosen(row({ amountCents: 6810 }), [a!, b!])]);
    const receipts = new Map([["file-1", first!.key]]);

    expect(planOf(one, [], receipts).map((p) => p.row)).toEqual([open]);
    expect(refusal(() => planOf(other, [], receipts))).toBe(
      "The receipt of the €68.10 charge on 08.07.2026 already holds an invoice this option gives to another charge.",
    );
    // A single invoice, whose tag names it.
    expect(refusal(() => planOf(other, [], new Map([["file-1", amazonDocKey(O1, "f")]])))).toMatch(/already holds/);
    // A receipt that is no invoice of the group, such as one put in by hand, says nothing about the option.
    expect(planOf(other, [], new Map([["file-1", null]]))).toHaveLength(1);
    expect(planOf(other, [], new Map([["file-1", amazonDocKey(O1, "elsewhere")]]))).toHaveLength(1);
    // One the caller didn't look up isn't taken for one of those.
    expect(() => planOf(other)).toThrow(/row 2.*receipt/);
  });
});

// ---- Against the command line ----

interface Case {
  shape: "combined" | "shared" | "one";
  /** The invoices filed, once per order that lists them: one PDF can be listed under several. */
  set: LoadedDocument[];
  /** The bank rows, one per charge. */
  rows: Line[];
  transactions: AmazonTransaction[];
  /** The orders' other invoice, which makes the run propose instead of attach. */
  other: LoadedDocument;
  sameName: boolean;
}

/** Some of the items, at least one, in their order. */
function someOf<T>(g: Gen, from: readonly T[]): T[] {
  const some = from.filter(() => g.bool());
  return some.length > 0 ? some : [g.pick(from)];
}

function shuffled<T>(g: Gen, from: readonly T[]): T[] {
  const rest = [...from];
  return from.map(() => rest.splice(g.int(0, rest.length - 1), 1)[0]!);
}

function drawCase(g: Gen): Case {
  const shape = g.pick(["combined", "combined", "shared", "one"] as const);
  // No two amounts are the same, so a row's charge is never in doubt.
  const amounts = Array.from({ length: shape === "one" ? 1 : g.int(2, 4) }, (_, n) => g.int(10, 900) * 10 + n);
  const sum = amounts.reduce((s, c) => s + c, 0);
  const totals = shape === "shared" ? [sum] : amounts;
  const charged = shape === "shared" ? amounts : [sum];
  // Every charge pays O2, so they are one group. A charge can pay others too, and not the same ones.
  const orders = charged.map(() => shuffled(g, g.bool(0.4) ? [O2] : [O2, ...someOf(g, [O1, O3])]));
  const set = totals.flatMap((cents, n) => {
    const known = g.bool(0.7) ? items(cents, `Ding ${n}`) : g.pick([null, undefined]);
    const id = `inv-${g.int(10, 99)}-${n}`;
    const listing = shape === "shared" ? [O2, ...someOf(g, [O1, O3, null])] : someOf(g, orders[0]!);
    return listing.flatMap((order) => (order ? [inv(order, id, cents, "invoice", known)] : []));
  });
  const days = charged.map(() => g.int(4, 28));
  const months = charged.map(() => g.pick([7, 7, 8]));
  return {
    shape,
    set,
    rows: charged.map((cents, n) => ({
      date: `${String(days[n]).padStart(2, "0")}.0${months[n]}.2026`,
      amount: formatMoney(cents),
      category: g.pick(["", "Office"]),
      details: g.pick(["", "", "typed"]),
      reference: g.bool() ? g.pick(orders[n]!) : "",
    })),
    transactions: charged.map((cents, n) => tx({ day: days[n], month: months[n], cents, orderIds: orders[n] })),
    other: inv(O2, "zz-other", shape === "one" ? sum : null),
    sameName: g.bool(0.3),
  };
}

const byOrder = (documents: readonly LoadedDocument[]): Record<string, LoadedDocument[]> =>
  Object.fromEntries([O1, O2, O3].map((id) => [id, documents.filter((x) => x.orderId === id)]));

describe("a chosen option filed by fileProposals", () => {
  it("leaves the Drive, the sheet and the log as a command-line run that attaches the same invoices does", async () => {
    const met = new Set<string>();
    await forAllAsync({ seed: 4961, runs: 300 }, drawCase, async (c) => {
      const attached = await world(c.rows, byOrder(c.set), c.transactions);
      const picked = await world(c.rows, byOrder([...c.set, c.other]), c.transactions);
      if (c.sameName)
        for (const w of [attached, picked])
          for (const month of [7, 8])
            for (const r of c.rows)
              w.fakes.drive.addFile(w.fakes.drive.addPath(folderPath(2026, month)), `Amazon_${r.amount}_${r.date}.pdf`);

      const byRun = await attached.run();
      const proposed = await picked.run();
      expect(proposed.filled).toEqual([]);
      const wanted = [...new Set(c.set.map((x) => x.id))].sort();
      const outcome = proposed.proposedCombinations[0]!.outcome;
      const nth =
        outcome.kind === "proposal"
          ? outcome.options.findIndex(
              (o) =>
                [...new Set(o.charges.flatMap((x) => x.invoices.map((i) => i.id)))].sort().join() === wanted.join(),
            )
          : -1;
      const filing = await picked.file(planChosenSets(choiceOf(proposed, nth), NAMES));

      expect(filing.needsYou).toEqual([]);
      expect(filing.problems).toEqual([]);
      const cases = (of: { filled: typeof filing.filled }) =>
        of.filled.map((f) => ({ ...f, case: f.case === "identical-group" ? "unique" : f.case }));
      expect(cases(filing)).toEqual(cases(byRun));
      expect(await left(picked)).toEqual(await left(attached));
      expect(picked.fakes.merge.calls).toEqual(attached.fakes.merge.calls);
      met.add(c.shape);
      if (c.set.length > wanted.length) met.add(`${c.shape}, listed twice`);
      if (c.shape === "shared" && new Set(byRun.filled.map((f) => f.docKey)).size > 1) met.add("shared as two files");
    });
    expect([...met].sort()).toEqual([
      "combined",
      "combined, listed twice",
      "one",
      "one, listed twice",
      "shared",
      "shared as two files",
      "shared, listed twice",
    ]);
  });

  /** One charge of €36.15 whose order has a fitting pair, one more invoice and one that can't be read. */
  const pair = (rows: Line[] = [{ amount: "€36.15" }]) =>
    world(rows, { [O1]: [inv(O1, "a", 1000), inv(O1, "b", 2615), inv(O1, "c", 300), inv(O1, "x", null)] }, [
      tx({ cents: 3615 }),
    ]);

  it("uploads and merges once when the same choice is filed twice, and says the row is filled", async () => {
    const w = await pair();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    const first = await w.file(plan);
    const after = await left(w);
    const second = await w.file(plan);

    expect(first.filled).toMatchObject([{ case: "combined", fileStatus: "uploaded" }]);
    expect(second.filled).toEqual([]);
    expect(second.needsYou).toMatchObject([{ kind: "sheet-skip", reason: "receipt-filled", leftInDrive: null }]);
    expect(w.fakes.drive.uploads).toHaveLength(1);
    expect(w.fakes.merge.calls).toHaveLength(1);
    expect(await left(w)).toEqual(after);
  });

  it("fills the row with the file a filing that stopped had uploaded, even when the invoices' files have gone", async () => {
    const w = await pair();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    w.sheet.throwOnTab = JULY;
    const stopped = await w.file(plan);
    expect(stopped.needsYou).toMatchObject([{ kind: "error", message: expect.stringContaining("Sheet write") }]);

    w.sheet.throwOnTab = null;
    w.fakes.disk.files.clear();
    // Another Mac's folder of the month turns out to be the older one (#683).
    const { drive } = w.fakes;
    const month = drive.folders.find((f) => f.id === drive.files.find((d) => d.appProperties.amazonDocKey)!.folderId)!;
    drive.folders.unshift({ ...month, id: "older" });
    const again = await w.file(plan);

    expect(again.needsYou).toEqual([]);
    expect(again.filled).toMatchObject([{ case: "combined", fileStatus: "reused" }]);
    expect(w.fakes.drive.uploads).toHaveLength(1);
    expect(w.fakes.merge.calls).toHaveLength(1);
    expect(w.sheet.cellAt(JULY, 1, 5).chipUris).toEqual([driveFileUrl(w.fakes.drive.uploads[0]!.id!)]);
  });

  it("skips and reports a row filled since the rule ran, naming the file left in Drive, and changes no cell", async () => {
    const w = await pair();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    w.sheet.tab(JULY).grid[1]![5] = filledCell("by-hand");
    const cells = structuredClone(w.sheet.tab(JULY).grid);

    const filing = await w.file(plan);

    expect(filing.filled).toEqual([]);
    expect(filing.needsYou).toMatchObject([
      {
        kind: "sheet-skip",
        reason: "receipt-filled",
        leftInDrive: { name: "Amazon_€36.15_08.07.2026 (combined 2).pdf" },
      },
    ]);
    expect(w.sheet.tab(JULY).grid).toEqual(cells);
  });

  it("skips and reports a row that moved since the rule ran", async () => {
    const w = await pair([{ amount: "€36.15" }, { date: "09.07.2026", vendor: "Muster", amount: "€5.00" }]);
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    w.sheet.tab(JULY).grid.splice(1, 0, sheetRow({ date: "07.07.2026", vendor: "Muster", amount: "€7.00" }));
    const filing = await w.file(plan);
    expect(filing.filled).toEqual([]);
    expect(filing.needsYou).toMatchObject([{ kind: "sheet-skip", reason: "row-changed" }]);
    expect(w.sheet.writes).toEqual([]);
  });

  const MINE: Line = { amount: "€36.15", reference: O1 };
  const ANOTHER: Line = { amount: "€36.15", reference: O2 };

  it("skips and reports another order's row of the same day and amount that stands in the row's place", async () => {
    const w = await pair([MINE]);
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    w.sheet.tab(JULY).grid.splice(1, 0, line(ANOTHER));
    const filing = await w.file(plan);
    expect(filing.filled).toEqual([]);
    expect(filing.needsYou).toMatchObject([
      { kind: "sheet-skip", reason: "row-changed", found: expect.stringContaining(`order ${O2}`) },
    ]);
    expect(w.sheet.writes).toEqual([]);
  });

  it("takes a row whose Reference no longer shows an order, or shows one now, for another row", async () => {
    for (const [then, now] of [
      [O1, "NOTPROVIDED"],
      ["", O1],
    ] as const) {
      const w = await pair([{ ...MINE, reference: then }]);
      const plan = planChosenSets(choiceOf(await w.run()), NAMES);
      w.sheet.tab(JULY).grid[1]![6] = cell(now);
      const filing = await w.file(plan);
      expect(filing.needsYou).toMatchObject([{ kind: "sheet-skip", reason: "row-changed" }]);
      // Reference can hold a bank reference, so only an order of Amazon's is ever repeated.
      expect(JSON.stringify(filing.needsYou)).not.toContain("NOTPROVIDED");
      expect(w.sheet.writes).toEqual([]);
    }
  });

  it("files on a tab with no Reference column", async () => {
    const w = await pair();
    const { grid } = w.sheet.tab(JULY);
    grid.forEach((r) => r.splice(6, 1));
    expect((await w.file(planChosenSets(choiceOf(await w.run()), NAMES))).filled).toHaveLength(1);
  });

  it.each([
    ["another order's", ANOTHER],
    ["one that can't be told from it", MINE],
  ])(
    "never fills a second row when the same choice is sent again and a row was added above, %s",
    async (_what, added) => {
      const w = await pair([MINE]);
      const plan = planChosenSets(choiceOf(await w.run()), NAMES);
      await w.file(plan);
      w.sheet.tab(JULY).grid.splice(1, 0, line(added));
      const again = await w.file(plan);
      expect(again.filled).toEqual([]);
      expect(again.needsYou).toMatchObject([
        { kind: "sheet-skip", reason: "receipt-filled", found: "this file, on row 3", leftInDrive: null },
      ]);
      expect(receiptsOn(w).map(([n]) => n)).toEqual([3]);
    },
  );

  it("fills both charges of a shared invoice that a refund with no credit note already holds", async () => {
    const w = await world(
      [
        { date: "28.07.2026", amount: "€15.00", reference: O1 },
        { date: "02.08.2026", amount: "€20.00", reference: O1 },
        { date: "30.07.2026", amount: "€35.00", reference: O1, category: "Refund" },
      ],
      { [O1]: [inv(O1, "s", 3500), inv(O1, "x", 111)] },
      [
        tx({ day: 28, cents: 1500 }),
        tx({ day: 2, month: 8, cents: 2000 }),
        tx({ day: 30, cents: 3500, kind: "refund" }),
      ],
    );
    expect((await w.run()).filled.map((f) => f.case)).toEqual(["refund-fallback"]);
    const filing = await w.file(planChosenSets(choiceOf(await w.run(), 0, tagsIn(w)), NAMES));
    expect(filing.needsYou).toEqual([]);
    expect(filing.filled.map((f) => f.row.tab)).toEqual([JULY, AUGUST]);
  });

  it("fills a charge of two orders with the one invoice a refund with no credit note already holds", async () => {
    const w = await world(
      [
        { date: "08.07.2026", amount: "€30.00" },
        { date: "12.07.2026", amount: "€30.00", reference: O1, category: "Refund" },
      ],
      { [O1]: [inv(O1, "a", 3000)], [O2]: [inv(O2, "c", 3000)] },
      [
        tx({ day: 8, cents: 3000, orderIds: [O1, O2] }),
        tx({ day: 12, cents: 3000, orderIds: [O1], kind: "refund" }),
      ],
    );
    expect((await w.run()).filled.map((f) => f.case)).toEqual(["refund-fallback"]);
    const result = await w.run();
    const plans = [0, 1].map((n) => planChosenSets(choiceOf(result, n, tagsIn(w)), NAMES));
    const filing = await w.file(plans.find(([p]) => p!.document.id === "a")!);
    expect(filing.needsYou).toEqual([]);
    expect(receiptsOn(w).map(([n]) => n)).toEqual([2, 3]);
  });

  it("writes nothing when the tab has gained a row that can't be told from the choice's, and says so", async () => {
    const w = await pair([MINE]);
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    w.sheet.tab(JULY).grid.splice(1, 0, line(MINE));
    const filing = await w.file(plan);
    expect(filing.filled).toEqual([]);
    expect(filing.needsYou).toMatchObject([
      {
        kind: "sheet-skip",
        reason: "rows-alike",
        found: `2 rows with this date, amount and order ${O1}, where the choice has 1`,
        leftInDrive: { name: "Amazon_€36.15_08.07.2026 (combined 2).pdf" },
      },
    ]);
    expect(w.sheet.writes).toEqual([]);
  });

  /** Two equal charges of one order on one day, whose rows show the same. Each option gives them other invoices. */
  const alike = (lines: Line[] = []) =>
    world(
      [{ amount: "€30.00", reference: O1 }, { amount: "€30.00", reference: O1 }, ...lines],
      { [O1]: [inv(O1, "a", 1000), inv(O1, "b", 2000), inv(O1, "c", 1300), inv(O1, "d", 1700)] },
      [tx({ cents: 3000 }), tx({ cents: 3000 })],
    );

  it("files both of an option's rows that can't be told apart, and never the same invoices on both", async () => {
    const w = await alike();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    expect(plan.map((p) => p.rowName)).toEqual([
      { orderId: O1, alike: 2, sharing: 1 },
      { orderId: O1, alike: 2, sharing: 1 },
    ]);
    // Only the first is filed; then the two rows change places, and the choice is sent again.
    w.fakes.disk.files.delete(plan[1]!.unmerged![0]!.localPath!);
    expect((await w.file(plan)).filled).toHaveLength(1);
    const { grid } = w.sheet.tab(JULY);
    grid.push(...grid.splice(1, 1));
    for (const p of plan) for (const u of p.unmerged!) w.fakes.disk.writeFileSync(u.localPath!, new Uint8Array([1]));
    const again = await w.file(plan);
    expect(again.filled).toEqual([]);
    expect(again.needsYou.map((n) => n.kind === "sheet-skip" && n.reason)).toEqual([
      "receipt-filled",
      "receipt-filled",
    ]);
    expect(receiptsOn(w).map(([n]) => n)).toEqual([3]);

    const whole = await alike();
    await whole.file(planChosenSets(choiceOf(await whole.run()), NAMES));
    expect(new Set(receiptsOn(whole).map(([, uri]) => uri)).size).toBe(2);
  });

  it("holds on drawn sheets: each receipt on no more rows than it was chosen for, and only on such rows", async () => {
    const met = new Set<string>();
    await forAllAsync(
      { seed: 4963, runs: 250 },
      (g) => ({
        shape: g.pick(["alike", "two", "shared", "pair"] as const),
        moves: g.array(1, 4, (h) => ({
          what: h.pick(["file", "same row added", "another's added", "rows swapped", "row gone"] as const),
          at: h.int(1, 3),
        })),
      }),
      async ({ shape, moves }) => {
        const w =
          shape === "pair"
            ? await pair([MINE])
            : shape === "alike"
              ? await alike()
              : await world(
                  [
                    { amount: "€30.00", reference: O1 },
                    { amount: "€26.00", reference: O1 },
                  ],
                  {
                    [O1]:
                      shape === "shared"
                        ? [inv(O1, "s", 5600), inv(O1, "t", 1)]
                        : [inv(O1, "a", 3000), inv(O1, "b", 2600), inv(O1, "c", 3000), inv(O1, "d", 2600)],
                  },
                  [tx({ cents: 3000 }), tx({ cents: 2600 })],
                );
        const plan = planChosenSets(choiceOf(await w.run()), NAMES);
        const { grid } = w.sheet.tab(JULY);
        for (const { what, at } of [...moves, { what: "file" as const, at: 0 }]) {
          const amount = grid[1]?.[2]?.text ?? "€30.00";
          if (what === "file")
            (await w.file(plan)).needsYou.forEach((n) => n.kind === "sheet-skip" && met.add(n.reason));
          if (what === "same row added") grid.splice(at, 0, line({ amount, reference: O1 }));
          if (what === "another's added") grid.splice(at, 0, line({ amount, reference: O2 }));
          if (what === "rows swapped" && grid.length > 2) grid.push(...grid.splice(1, 1));
          if (what === "row gone" && grid.length > 1) grid.splice(Math.min(at, grid.length - 1), 1);

          const on = receiptsOn(w);
          for (const file of w.fakes.drive.uploads) {
            const chosenFor = plan.filter((p) => p.key === file.appProperties!.amazonDocKey);
            const rows = on.filter(([, uri]) => uri === driveFileUrl(file.id!)).map(([n]) => grid[n - 1]!);
            expect(rows.length).toBeLessThanOrEqual(chosenFor.length);
            for (const r of rows) {
              expect(chosenFor.map((p) => p.row.amountText)).toContain(r[2]!.text);
              expect(r[6]!.text).toBe(O1);
            }
          }
          if (on.length === plan.length) met.add("all filed");
        }
      },
    );
    expect([...met].sort()).toEqual(["all filed", "receipt-filled", "row-changed", "rows-alike"]);
  });

  it("refuses the other option once one is filed in part, and files the rest of that one", async () => {
    const set = [2130, 4680, 3760, 3050, 1980].map((cents, n) => inv(O1, "abcef"[n]!, cents));
    const w = await world(
      [
        { date: "08.07.2026", amount: "€68.10", reference: O1 },
        { date: "09.07.2026", amount: "€87.90", reference: O1 },
      ],
      { [O1]: set },
      [tx({ day: 8, cents: 6810 }), tx({ day: 9, cents: 8790 })],
    );
    w.fakes.disk.files.delete(set[4]!.localPath!);
    expect((await w.file(planChosenSets(choiceOf(await w.run()), NAMES))).filled).toMatchObject([
      { row: { rowIndex: 1 } },
    ]);

    w.fakes.disk.writeFileSync(set[4]!.localPath!, new TextEncoder().encode("%PDF f"));
    const again = await w.run();
    expect(() => planChosenSets(choiceOf(again, 1, tagsIn(w)), NAMES)).toThrow(OptionRefusedError);
    const rest = await w.file(planChosenSets(choiceOf(again, 0, tagsIn(w)), NAMES));
    expect(rest.filled).toMatchObject([{ row: { rowIndex: 2 }, case: "combined" }]);
    expect(rest.needsYou).toEqual([]);
  });

  it("uploads and logs nothing when an invoice of the set is no longer on this Mac, and names its order, not its path", async () => {
    const w = await pair();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    w.fakes.disk.files.delete(inv(O1, "b", 2615).localPath!);
    const filing = await w.file(plan);
    expect(filing.needsYou).toMatchObject([
      { kind: "error", message: `Order ${O1}: the invoice's file is no longer on this Mac, so it wasn't uploaded` },
    ]);
    expect(w.fakes.merge.calls).toEqual([]);
    expect(await left(w)).toMatchObject({ files: [], log: [] });
  });

  /** Two charges of one order that split two ways, one of the ways with a single invoice for each. */
  const two = () =>
    world(
      [
        { date: "08.07.2026", amount: "€30.00" },
        { date: "09.07.2026", amount: "€26.00" },
      ],
      { [O1]: [inv(O1, "a", 3000), inv(O1, "b", 2600), inv(O1, "c", 3000), inv(O1, "d", 2600)] },
      [tx({ day: 8, cents: 3000 }), tx({ day: 9, cents: 2600 })],
    );

  it("checks a single invoice's file too, before anything is logged, and files the option's other charge", async () => {
    const w = await two();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    expect(plan.map((p) => p.case)).toEqual(["unique", "unique"]);
    w.fakes.disk.files.delete(plan[0]!.document.localPath!);
    const filing = await w.file(plan);
    expect(filing.needsYou).toMatchObject([{ kind: "error", row: { rowIndex: 1 } }]);
    expect(filing.filled).toMatchObject([{ row: { rowIndex: 2 }, fileStatus: "uploaded" }]);
    expect((await w.changes()).filter((r) => r.Kind === "file uploaded")).toHaveLength(1);
    expect(w.fakes.drive.uploads.map((u) => u.localPath)).toEqual([plan[1]!.document.localPath]);
  });

  it("puts a merge that fails in Needs you for its own row, and files the option's other charge", async () => {
    const w = await world(
      [
        { date: "08.07.2026", amount: "€30.00" },
        { date: "09.07.2026", amount: "€26.00" },
      ],
      {
        [O1]: [inv(O1, "a", 1000), inv(O1, "b", 2000), inv(O1, "e", 2600), inv(O1, "f", 2600)],
      },
      [tx({ day: 8, cents: 3000 }), tx({ day: 9, cents: 2600 })],
    );
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    expect(plan.map((p) => p.case)).toEqual(["combined", "unique"]);
    w.fakes.merge.failWith = new Error("broken PDF");
    const filing = await w.file(plan);
    expect(filing.needsYou).toMatchObject([{ kind: "error", row: { rowIndex: 1 }, message: "broken PDF" }]);
    expect(filing.filled.map((f) => f.row.rowIndex)).toEqual([2]);
  });

  it("uploads and writes nothing in a dry run, and gives the names a live filing gives", async () => {
    const w = await pair();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    const filing = await w.file(plan, { dryRun: true });
    expect(filing.filled.map((f) => [f.file.name, f.fileStatus])).toEqual([
      ["Amazon_€36.15_08.07.2026 (combined 2).pdf", "would-upload"],
    ]);
    expect(await left(w)).toMatchObject({ files: [], log: [] });
    expect(w.sheet.writes).toEqual([]);
  });

  it("refuses a live production target before any port is called", async () => {
    const w = await pair();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    const reads = new Map(w.sheet.reads);
    const production = { sheet: { ...FINANCE, isProduction: true }, drive: TEST_DRIVE, production: false };
    await expect(w.file(plan, { targets: production })).rejects.toThrow(/Refusing to write to PRODUCTION/);
    expect(w.sheet.reads).toEqual(reads);
    expect(w.fakes.drive.uploads).toEqual([]);
  });

  it("keeps a filled cell it can't write as the command line does: Details typed meanwhile stay", async () => {
    const w = await pair();
    const plan = planChosenSets(choiceOf(await w.run()), NAMES);
    w.sheet.tab(JULY).grid[1]![4] = cell("typed meanwhile");
    const filing = await w.file(plan);
    expect(filing.filled).toHaveLength(1);
    expect(w.sheet.cellAt(JULY, 1, 4).text).toBe("typed meanwhile");
  });
});
