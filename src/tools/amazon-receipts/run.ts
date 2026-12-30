// The Amazon receipts run: reads the month tabs, matches the pending Amazon rows to transactions,
// loads and chooses the documents, uploads them to Drive and writes the sheet. All I/O goes through the
// ports, so tests drive it with fakes; the choosing, naming and sheet-planning rules live in
// match.ts, naming.ts, chosen-sets.ts, upload.ts and sheet-writes.ts.

import { join } from "node:path";
import { type CalendarDate, compareDates, formatDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import { parseMonthTab } from "../../shared/tabs";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import { mergePdfs, type MergedPdf } from "../receipts-inbox/merge";
import { D01_ORDER_ID } from "./amazon/pages";
import { AmazonSessionError, type SessionErrorKind } from "./amazon/errors";
import type { AmazonTransaction } from "./amazon/transactions";
import { COMBINED_ID, combinedDocument, nameDocument } from "./chosen-sets";
import { type ChargeItem, chargeItems, type DocumentItems, itemsNote } from "./invoices/items";
import {
  chooseDocument,
  hasBadDate,
  matchRows,
  type DocumentChoice,
  type OrderDocument,
  type RowDecision,
  type SheetRow,
  shareEqualDocuments,
  summaryForLeftoverCharge,
  sharedInvoiceGaps,
} from "./match";
import {
  type AmazonSheetRow,
  checkLiveTargets,
  collectionStart,
  inScope,
  type LiveTargets,
  matchSet,
  pendingRows,
  readAmazonRows,
  type Scope,
} from "./sheet-rows";
import { detailsNote, HOUSE_ITEMS, type RowName, type RowToWrite, type SheetsPort, type SkipReason, writeSheetUpdates } from "./sheet-writes";
import { errorText } from "./error-text";
import { type CombinationGroup, proposeCombinations, type SolvedGroup } from "./sum-proposals";
import {
  amazonDocKey,
  type DrivePort,
  findByDocKey,
  findMonthFolders,
  type ReceiptFile,
  type ReceiptToUpload,
  type UploadOutcome,
  uploadReceipts,
} from "./upload";

/** A document with its downloaded file; `localPath` is null for a summary that is listed but not downloaded yet. */
export interface LoadedDocument extends OrderDocument {
  localPath: string | null;
  /** MD5 of the downloaded PDF (hex), for comparing with Drive's md5Checksum. */
  md5?: string | null;
  /** The items and discount read off the PDF (invoices/items.ts); null when unreadable, absent in old recordings. */
  items?: DocumentItems | null;
}

/** Merges PDFs into one file, pages in the order of `paths`. The real one is `mergePdfs`. */
export type MergePort = (paths: readonly string[], outPath: string) => Promise<MergedPdf>;

/** The merge, and the folder it makes the combined PDFs in. */
interface Merging {
  pdfs: MergePort;
  into: string;
}

export interface AmazonPort {
  collectTransactions(since: CalendarDate): Promise<AmazonTransaction[]>;
  /**
   * Not for D01- orders. Lists the order, downloads invoices and credit notes, and reads their totals.
   * The order summary, if listed, comes back as { id: "order-summary", totalCents: null, localPath: null }.
   */
  loadOrderDocuments(orderId: string): Promise<LoadedDocument[]>;
  /** Prints the order summary (normal or D01-) to PDF and reads its total. */
  downloadSummary(orderId: string): Promise<LoadedDocument>;
}

export interface RunPorts {
  sheets: SheetsPort;
  amazon: AmazonPort;
  drive: DrivePort;
  /** For a charge covered by several invoices (case `combined`). Defaults to the real `mergePdfs`. */
  merge?: MergePort;
  log: (line: string) => void;
  /**
   * On the write path, the run's change keys: each document is one Change, its upload and the cells of every
   * row it fills. Absent off the path.
   */
  keys?: ChangeKeys;
  /**
   * The run lock's: asked before each upload and each tab. Once true, the only rows still written are those of a
   * document this run uploaded.
   */
  shouldStop?: () => boolean;
}

const DOCUMENT_WORDS: Record<OrderDocument["kind"], string> = {
  invoice: "invoice",
  "credit-note": "credit note",
  "order-summary": "order summary",
};

/** The Why of a document's Change: what it is and its order, in plain words. */
export function amazonChangeWhy(document: Pick<OrderDocument, "id" | "orderId" | "kind">): string {
  if (document.id.startsWith(COMBINED_ID)) return `Amazon invoices combined for order ${document.orderId}`;
  return `Amazon ${DOCUMENT_WORDS[document.kind]} for order ${document.orderId}`;
}

export interface RunOptions {
  vendorName: string;
  windowDays: number;
  dryRun: boolean;
  tab: string | null;
  since: CalendarDate | null;
  /** monthFolderPath(config, driveTarget, year, month), bound by the caller. */
  folderPath: (year: number, month: number) => string[];
  targets: LiveTargets;
  /** Where combined PDFs are made on this Mac, each in its order's folder, beside the documents they join. */
  downloads: string;
}

export type CaseLabel =
  | "unique"
  | "identical-group"
  | "shared-invoice"
  | "combined"
  | "prime"
  | "digital"
  | "no-seller-invoice"
  | "refund"
  | "refund-fallback";

export interface FilledEntry {
  row: AmazonSheetRow;
  file: ReceiptFile;
  /** `would-upload` in a dry run. */
  fileStatus: UploadOutcome["status"];
  docKey: string;
  orderId: string;
  case: CaseLabel;
  receipt: "chip" | "hyperlink";
  categorySet: boolean;
  /** The note written to Details. */
  note: string | null;
  /** A note that was wanted but Details was already filled. An items note alone is not reported. */
  noteNotWritten: { note: string; found: string } | null;
  /** What the charge covers, with each item's share of the discount. Absent when the items are unknown or the document is shared by several charges. */
  items?: ChargeItem[];
}

export type NeedsYou =
  | { kind: "bad-date" | "bad-amount" | "unmatched"; row: AmazonSheetRow }
  | { kind: "ambiguous"; row: AmazonSheetRow; candidates: AmazonTransaction[] }
  | { kind: "ambiguous-invoice"; row: AmazonSheetRow; orderIds: string[]; candidates: OrderDocument[] }
  | { kind: "no-document"; row: AmazonSheetRow; orderIds: string[] }
  | { kind: "shared-total-unknown"; row: AmazonSheetRow; orderId: string; charges: number }
  | { kind: "error"; row: AmazonSheetRow; message: string }
  | {
      kind: "sheet-skip";
      row: AmazonSheetRow;
      reason: SkipReason;
      found: string;
      /** The file this run uploaded for the row and that no filled row uses. */
      leftInDrive: ReceiptFile | null;
    };

export type NeedsYouKind = NeedsYou["kind"];

export interface SharedFlag {
  orderId: string;
  file: ReceiptFile | null;
  totalCents: number | null;
  chargedCents: number;
  /** Total minus charged; null when the total is unknown. */
  gapCents: number | null;
  charges: number;
}

export interface RunResult {
  dryRun: boolean;
  scope: Scope;
  window: { start: CalendarDate | null; transactions: number; matchWindowDays: number };
  filled: FilledEntry[];
  needsYou: NeedsYou[];
  flags: { sharedInvoices: SharedFlag[] };
  /** Invoices that add up to charges left in Needs you. Only proposed: nothing is attached or written. */
  proposedCombinations: CombinationGroup<AmazonSheetRow>[];
  problems: string[];
  counts: {
    filled: number;
    reusedFiles: number;
    newFiles: number;
    /** In-scope rows that already had a receipt. */
    alreadyFilled: number;
    needsYou: Partial<Record<NeedsYouKind, number>>;
    problems: number;
  };
  fatal: string | null;
  /** What Amazon showed when it stopped answering as signed in (AmazonSessionError), or null when it never did. */
  sessionLapsed: SessionErrorKind | null;
}

/** A run's own result: its groups hold every invoice, with its file and items, so a chosen option can be filed. */
export interface AmazonRun extends RunResult {
  proposedCombinations: SolvedGroup<AmazonSheetRow, LoadedDocument>[];
  /**
   * The orders of every matched charge whose documents couldn't all be loaded, a filled row's too. That charge is in no
   * group, so a group with one of these orders may lack a charge.
   */
  notLoaded: string[];
  /**
   * The orders of every charge that a row may be, when it could be more than one and the run can't tell which. That row
   * is in no group, a filled one either, so a group with one of these orders may lack its charge.
   */
  notTold: string[];
}

const PRIME_DESCRIPTOR = "AMZNPrime DE";
const SESSION_LAPSED = "Amazon session lapsed. Sign in to Amazon in the app";

type Matched = Extract<RowDecision, { status: "matched" }>;

interface Entry {
  row: AmazonSheetRow;
  transaction: AmazonTransaction;
  decision: Matched;
  /** Pending and in scope: the run fills it. Otherwise a filled row that shares an order with a target. */
  target: boolean;
  documents: LoadedDocument[];
}

interface Prepared {
  entry: Entry;
  document: LoadedDocument;
  flag: null | "no-seller-invoice" | "refund-fallback";
  label: "prime" | "digital" | null;
  choice: DocumentChoice;
  /** The number of invoices merged into `document`, for a combined choice. */
  parts?: number;
}

export async function runAmazonReceipts(ports: RunPorts, opts: RunOptions): Promise<AmazonRun> {
  const { sheets, amazon, log } = ports;
  checkLiveTargets(opts.targets, opts.dryRun);
  if (opts.dryRun && (opts.targets.sheet.isProduction || opts.targets.drive.isProduction)) {
    log("Warning: dry run against PRODUCTION. Nothing is written.");
  }

  // 1. Read the rows.
  const { rows, badAmounts } = await readSheetRows(sheets, opts.vendorName, opts.tab);

  // 2. Scope and window.
  const scope: Scope = { tab: opts.tab, since: opts.since };
  const pending = pendingRows(rows, scope);
  log(`Read ${rows.length} ${opts.vendorName} rows: ${pending.length} need a receipt`);

  const needsYou: NeedsYou[] = [
    ...rows.filter((r) => inScope(r, scope) && hasBadDate(r) && !r.hasReceipt).map((row): NeedsYou => ({ kind: "bad-date", row })),
    ...badAmounts.filter((r) => inScope(r, scope) && !r.hasReceipt).map((row): NeedsYou => ({ kind: "bad-amount", row })),
  ];
  const filled: FilledEntry[] = [];
  const problems: string[] = [];
  const sharedInvoices: SharedFlag[] = [];
  let proposedCombinations: AmazonRun["proposedCombinations"] = [];
  let notLoaded: string[] = [];
  let notTold: string[] = [];
  let lapsed: SessionErrorKind | null = null;
  let start: CalendarDate | null = null;
  let transactionCount = 0;
  let fatal: string | null = null;

  const result = (): AmazonRun => {
    const reused = new Set(filled.filter((f) => f.fileStatus === "reused").map((f) => f.docKey));
    const added = new Set(filled.filter((f) => f.fileStatus !== "reused").map((f) => f.docKey));
    const byKind: Partial<Record<NeedsYouKind, number>> = {};
    for (const n of needsYou) byKind[n.kind] = (byKind[n.kind] ?? 0) + 1;
    return {
      dryRun: opts.dryRun,
      scope,
      window: { start, transactions: transactionCount, matchWindowDays: opts.windowDays },
      filled,
      needsYou,
      flags: { sharedInvoices },
      proposedCombinations,
      notLoaded,
      notTold,
      problems,
      counts: {
        filled: filled.length,
        reusedFiles: reused.size,
        newFiles: added.size,
        alreadyFilled: rows.filter((r) => inScope(r, scope) && r.hasReceipt && !hasBadDate(r)).length,
        needsYou: byKind,
        problems: problems.length,
      },
      fatal,
      sessionLapsed: lapsed,
    };
  };

  // 3 to 6. Collect, match, load, choose and name.
  const proposed = await proposeReceipts(amazon, log, rows, pending, scope, {
    vendorName: opts.vendorName,
    windowDays: opts.windowDays,
    folderPath: opts.folderPath,
    downloadSummaries: true,
    merge: { pdfs: ports.merge ?? mergePdfs, into: opts.downloads },
  });
  start = proposed.start;
  transactionCount = proposed.transactions;
  lapsed = proposed.lapsed;
  needsYou.push(...proposed.needsYou);
  proposedCombinations = proposed.combinations;
  notLoaded = proposed.notLoaded;
  notTold = proposed.notTold;
  if (proposed.fatal !== null) {
    fatal = proposed.fatal;
    problems.push(SESSION_LAPSED);
    return result();
  }

  // 7 and 8. Store and write. This run has just downloaded its files, so none is looked for.
  const { stored, ...filing } = await fileProposals({ ...ports, hasFile: null }, proposed.proposals, opts);
  needsYou.push(...filing.needsYou);
  filled.push(...filing.filled);
  problems.push(...filing.problems);

  // 9. Result.
  for (const gap of proposed.gaps) {
    const key = amazonDocKey(gap.document.orderId, gap.document.id);
    const members = proposed.proposals.filter((p) => p.key === key);
    if (members.length === 0) continue;
    const member = members.find((m) => stored.has(m));
    const outcome = member ? stored.get(member)! : null;
    sharedInvoices.push({
      orderId: gap.document.orderId,
      file: outcome && "file" in outcome ? outcome.file : null,
      totalCents: gap.document.totalCents,
      chargedCents: gap.chargedCents,
      gapCents: gap.gapCents,
      charges: gap.rows.length,
    });
  }
  return result();
}

/** What storing and writing a run's proposals came to. */
export interface Filing {
  /** In row order. */
  filled: FilledEntry[];
  needsYou: NeedsYou[];
  problems: string[];
  /** Each proposal's file in Drive; none for one that has no local file or whose folder failed. */
  stored: Map<FilingProposal, UploadOutcome>;
}

export interface FilingPorts extends Pick<RunPorts, "sheets" | "drive" | "merge" | "log" | "keys" | "shouldStop"> {
  /**
   * Whether a local file is still there, for proposals planned some time after their documents were downloaded. An
   * upload is logged before it is made, so a document whose file has gone goes to Needs you before anything is logged,
   * and only its own rows go without. Null for a run that has just downloaded them: an upload then fails by itself.
   */
  hasFile: ((path: string) => Promise<boolean>) | null;
}

/**
 * Steps 7 and 8 of the run: uploads each proposal's document to its month folder and writes its row. Also files a
 * chosen option of a proposal (planChosenSets), whose sets it merges first. Every row is read again before it is
 * written, and a document already in its folder is used as it is, so filing the same proposals again uploads nothing.
 * A chosen option's rows are told by their order too (RowName), so it never goes on another row, or on a second one.
 * One filing at a time: two at once could each upload the document.
 */
export async function fileProposals(
  ports: FilingPorts,
  proposals: readonly FilingProposal[],
  opts: Pick<RunOptions, "vendorName" | "dryRun" | "targets" | "downloads">,
): Promise<Filing> {
  const { sheets, drive, log } = ports;
  checkLiveTargets(opts.targets, opts.dryRun);
  const needsYou: NeedsYou[] = [];
  const filled: FilledEntry[] = [];
  const problems: string[] = [];
  const local = await localDocuments(ports, proposals, opts.downloads);

  // 7. Store. All the rows of one document share one file.
  const receipts: (ReceiptToUpload & { proposal: FilingProposal })[] = [];
  for (const p of proposals) {
    const document = local.get(p.key) ?? p.document;
    if (document instanceof Error) {
      needsYou.push({ kind: "error", row: p.row, message: errorText(document) });
      continue;
    }
    if (document.localPath === null) {
      needsYou.push({ kind: "error", row: p.row, message: `Order ${document.orderId}: the ${document.kind} was not downloaded` });
      continue;
    }
    receipts.push({ orderId: document.orderId, documentId: document.id, baseName: p.baseName, localPath: document.localPath, folderPath: p.folderPath, proposal: p });
  }

  // One Change per document: the cells of every row it fills are assigned to its key here, and its upload joins
  // the key below, so the upload's row comes first and names the file the cells point at.
  const keys = ports.keys ?? NO_KEYS;
  for (const r of receipts) {
    const p = r.proposal;
    keys.assign(p.key, amazonChangeWhy(p.document), { cells: [{ tab: p.row.tab, row: p.row.rowIndex }] });
  }
  const under = <T>(key: string, body: () => Promise<T>): Promise<T> =>
    keys.under(key, amazonChangeWhy(receipts.find((r) => r.proposal.key === key)!.proposal.document), body);

  const byFolder = new Map<string, typeof receipts>();
  for (const r of receipts) byFolder.set(r.folderPath.join("/"), [...(byFolder.get(r.folderPath.join("/")) ?? []), r]);

  const fail = (row: AmazonSheetRow, message: string): void => {
    needsYou.push({ kind: "error", row, message });
  };

  const stored = new Map<FilingProposal, Exclude<UploadOutcome, { status: "not-reached" }>>();
  for (const [folder, list] of byFolder) {
    if (ports.shouldStop?.()) break;
    try {
      const outcomes = await uploadReceipts(drive, list, { dryRun: opts.dryRun, reuseByName: opts.targets.realFolders === true, under, shouldStop: ports.shouldStop });
      list.forEach((r, i) => {
        const outcome = outcomes[i]!;
        if (outcome.status !== "not-reached") stored.set(r.proposal, outcome);
      });
      log(`${folder}: ${new Set(list.filter((r) => stored.has(r.proposal)).map((r) => r.proposal.key)).size} documents`);
    } catch (err) {
      for (const r of list) fail(r.proposal.row, `Drive upload failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 8. Write, one tab at a time. A run told to stop still writes the rows of the documents it uploaded.
  const uploaded = new Set([...stored.values()].flatMap((o) => (o.status === "uploaded" ? [o.file.id] : [])));
  const toWrite: { proposal: FilingProposal; write: RowToWrite; items: ChargeItem[] | null; itemsOnly: boolean }[] = [];
  for (const r of receipts) {
    const outcome = stored.get(r.proposal);
    if (!outcome) continue;
    const p = r.proposal;
    if (outcome.status === "ambiguous-name") {
      fail(p.row, `Order ${p.document.orderId}: more than one invoice could be this file, so nothing was linked or uploaded; pick by hand among ${outcome.candidates.join(", ")}`);
      continue;
    }
    const shared = p.charges >= 2 ? { charges: p.charges, orderId: p.document.orderId } : null;
    const known = itemsOf(p);
    // A Prime fee's one item is no news; the items still go in the report.
    const note = detailsNote({ flag: p.flag, shared, items: p.case === "prime" ? null : known?.note });
    toWrite.push({
      proposal: p,
      write: { row: p.row, vendor: opts.vendorName, category: HOUSE_ITEMS, file: outcome.file, note, ...(p.rowName ? { rowName: p.rowName } : {}) },
      items: known?.items ?? null,
      itemsOnly: detailsNote({ flag: p.flag, shared }) === null,
    });
  }

  const byTab = new Map<string, typeof toWrite>();
  for (const item of toWrite) byTab.set(item.write.row.tab, [...(byTab.get(item.write.row.tab) ?? []), item]);

  const skipped: { row: AmazonSheetRow; reason: SkipReason; found: string; proposal: FilingProposal; file: ReceiptFile }[] = [];
  for (const [title, items] of byTab) {
    try {
      const written = await writeSheetUpdates(sheets, items.map((i) => i.write), { dryRun: opts.dryRun, shouldStop: ports.shouldStop, uploaded });
      problems.push(...written.problems);
      written.outcomes.forEach((outcome, i) => {
        const { proposal: p, items: chargeList, itemsOnly } = items[i]!;
        if (outcome.status === "not-reached") return;
        if (outcome.status === "skipped") {
          skipped.push({ row: p.row, reason: outcome.reason, found: outcome.found, proposal: p, file: outcome.file });
          return;
        }
        filled.push({
          row: p.row,
          file: outcome.file,
          fileStatus: stored.get(p)!.status,
          docKey: p.key,
          orderId: p.document.orderId,
          case: p.case,
          receipt: outcome.receipt,
          categorySet: outcome.categorySet,
          note: outcome.noteSet,
          noteNotWritten: itemsOnly ? null : outcome.noteNotWritten,
          ...(chargeList ? { items: chargeList } : {}),
        });
      });
    } catch (err) {
      const message = `Sheet write to ${title} failed: ${err instanceof Error ? err.message : String(err)}`;
      for (const item of items) fail(item.proposal.row, message);
    }
  }
  filled.sort((a, b) => byRowOrder(a.row, b.row));

  const used = new Set(filled.map((f) => f.file.id));
  for (const s of skipped) {
    const upload = stored.get(s.proposal)!;
    const left = upload.status === "uploaded" && !used.has(upload.file.id) ? upload.file : null;
    needsYou.push({ kind: "sheet-skip", row: s.row, reason: s.reason, found: s.found, leftInDrive: left });
  }
  return { filled, needsYou, problems, stored };
}

/**
 * By key, each document that isn't simply ready: a set still to be merged and, with `hasFile`, every other one. Gives
 * the document with its local file, or why it has none, so only its own rows go without. One already in its month
 * folder needs no local file, so nothing is merged or looked for.
 */
async function localDocuments(
  ports: FilingPorts,
  proposals: readonly FilingProposal[],
  downloads: string,
): Promise<Map<string, LoadedDocument | Error>> {
  const { drive, hasFile } = ports;
  const found = new Map<string, LoadedDocument | Error>();
  const documentOf = async ({ document, unmerged, folderPath, key }: FilingProposal): Promise<LoadedDocument> => {
    if ((await findByDocKey(drive, await findMonthFolders(drive, folderPath, false), key)).length > 0) {
      return unmerged ? { ...document, localPath: mergedPath(document, downloads) } : document;
    }
    for (const d of unmerged ?? [document]) {
      if (hasFile && d.localPath !== null && !(await hasFile(d.localPath))) {
        throw new Error(`Order ${d.orderId}: the ${d.kind}'s file is no longer on this Mac, so it wasn't uploaded`);
      }
    }
    return unmerged ? mergeParts(document, unmerged, { pdfs: ports.merge ?? mergePdfs, into: downloads }) : document;
  };
  for (const p of proposals) {
    if (found.has(p.key) || (!p.unmerged && !hasFile)) continue;
    found.set(p.key, await documentOf(p).catch((err: unknown) => (err instanceof Error ? err : new Error(String(err)))));
  }
  return found;
}

/** The run's counts in words: the console's last line and a logged run's `run finished`. */
export function amazonSummaryLine(result: RunResult): string {
  const rows = result.filled.length;
  const problems = result.problems.length;
  return (
    `${result.dryRun ? "Would fill" : "Filled"} ${rows} ${rows === 1 ? "row" : "rows"}; ${result.needsYou.length} need you; ` +
    `${problems} ${problems === 1 ? "problem" : "problems"}`
  );
}

/** Every month tab is read, even for a run of one tab, so filled rows elsewhere keep their charges. */
async function readSheetRows(
  sheets: Pick<SheetsPort, "listTabs" | "readCells">,
  vendorName: string,
  tab: string | null,
): Promise<{ rows: AmazonSheetRow[]; badAmounts: AmazonSheetRow[] }> {
  const monthTabs = (await sheets.listTabs()).filter((t) => parseMonthTab(t.title));
  if (tab !== null && !monthTabs.some((t) => t.title === tab)) {
    throw new Error(`No month tab named "${tab}". Month tabs: ${monthTabs.map((t) => t.title).join(", ")}`);
  }
  const rows: AmazonSheetRow[] = [];
  const badAmounts: AmazonSheetRow[] = [];
  for (const t of monthTabs) {
    const read = readAmazonRows(t.title, await sheets.readCells(t.title), vendorName);
    rows.push(...read.rows);
    badAmounts.push(...read.badAmounts);
  }
  return { rows, badAmounts };
}

export interface ProposeOptions {
  vendorName: string;
  windowDays: number;
  folderPath: (year: number, month: number) => string[];
  /** False in a validation run: Prime and order summaries are named without printing them. */
  downloadSummaries: boolean;
  /** Merges the parts of a combined document. Absent in a validation run, which names the file without making it. */
  merge?: Merging;
}

/** The document, name and folder one row gets: what fileProposals stores and writes. */
export interface FilingProposal {
  row: AmazonSheetRow;
  document: LoadedDocument;
  /** amazonDocKey of the document; every row with the same key shares one file. */
  key: string;
  baseName: string;
  folderPath: string[];
  case: CaseLabel;
  flag: Prepared["flag"];
  /** Charges that share the document, for the Details note. */
  charges: number;
  /** The number of invoices merged into the document, for case `combined`. */
  parts?: number;
  /** The invoices fileProposals still has to merge into `document`, in id order. Absent when the run merged them. */
  unmerged?: LoadedDocument[];
  /** For a choice, which can be minutes old: what tells its row from the others when it is written. Absent in a run's own. */
  rowName?: RowName;
}

/** What the run gives one target row, with the match it rests on. */
export interface Proposal extends FilingProposal {
  decision: Matched;
}

export interface Proposals {
  start: CalendarDate | null;
  transactions: number;
  /** In row order. */
  proposals: Proposal[];
  /** For target rows only. */
  needsYou: NeedsYou[];
  gaps: ReturnType<typeof sharedInvoiceGaps>;
  /** The proposal rule's groups for charges no document was chosen for (sum-proposals.ts). */
  combinations: AmazonRun["proposedCombinations"];
  /** AmazonRun's, both. */
  notLoaded: string[];
  notTold: string[];
  /** What Amazon showed when the session lapsed: the first one, since nothing is asked of Amazon after it. */
  lapsed: SessionErrorKind | null;
  /** Set when the session lapsed while collecting; nothing else was done. */
  fatal: string | null;
}

/**
 * Collects the transactions, matches every row, and for each matched target loads and chooses its
 * document and names it. Filled rows that share an order with a target take part, so shared
 * invoices are named over all their charges.
 */
async function proposeReceipts(
  amazon: AmazonPort,
  log: (line: string) => void,
  rows: readonly AmazonSheetRow[],
  targetRows: readonly AmazonSheetRow[],
  scope: Scope,
  opts: ProposeOptions,
): Promise<Proposals> {
  const needsYou: NeedsYou[] = [];
  const out: Proposals = { start: null, transactions: 0, proposals: [], needsYou, gaps: [], combinations: [], notLoaded: [], notTold: [], lapsed: null, fatal: null };
  const start = collectionStart(targetRows, opts.windowDays);
  out.start = start;
  if (start === null) return out;

  // 3. Collect.
  let transactions: AmazonTransaction[];
  try {
    transactions = await amazon.collectTransactions(start);
  } catch (err) {
    if (!(err instanceof AmazonSessionError)) throw err;
    out.lapsed = err.kind;
    out.fatal = `${SESSION_LAPSED} (${err.message})`;
    return out;
  }
  out.transactions = transactions.length;
  log(`Collected ${transactions.length} Amazon transactions since ${formatDate(start)}`);

  // 4. Match.
  const targetSet = new Set<SheetRow>(targetRows);
  const decisions = matchRows(matchSet(rows, scope, start, opts.windowDays), transactions, opts.windowDays);
  const targets: Matched[] = [];
  const otherMatches: Matched[] = [];
  for (const decision of decisions) {
    const row = decision.row as AmazonSheetRow;
    if (decision.status === "ambiguous") out.notTold.push(...decision.candidates.filter((t) => t.kind === "charge").flatMap((t) => t.orderIds));
    if (decision.status === "matched") (targetSet.has(row) ? targets : otherMatches).push(decision);
    else if (targetSet.has(row) && decision.status === "unmatched") needsYou.push({ kind: "unmatched", row });
    else if (targetSet.has(row) && decision.status === "ambiguous") {
      needsYou.push({ kind: "ambiguous", row, candidates: decision.candidates });
    }
  }
  targets.sort((a, b) => byRowOrder(a.row, b.row));
  const targetOrders = new Set(targets.flatMap((t) => t.transaction.orderIds));
  const related = otherMatches
    .filter((m) => m.transaction.orderIds.some((id) => targetOrders.has(id)))
    .sort((a, b) => byRowOrder(a.row, b.row));

  // 5. Documents, one load per order for the whole run. A failure is cached too.
  const loads = new Map<string, Promise<LoadedDocument[]>>();
  const summaries = new Map<string, Promise<LoadedDocument>>();
  const once = <T>(cache: Map<string, Promise<T>>, orderId: string, work: () => Promise<T>): Promise<T> => {
    let promise = cache.get(orderId);
    if (!promise) {
      promise = (async () => {
        if (out.lapsed !== null) throw new Error(SESSION_LAPSED);
        try {
          return await work();
        } catch (err) {
          if (err instanceof AmazonSessionError) {
            out.lapsed = err.kind;
            throw new Error(SESSION_LAPSED, { cause: err });
          }
          throw new Error(`Order ${orderId}: ${errorText(err)}`, { cause: err });
        }
      })();
      cache.set(orderId, promise);
    }
    return promise;
  };
  const fail = (entry: Entry, err: unknown): void => {
    if (entry.target) needsYou.push({ kind: "error", row: entry.row, message: errorText(err) });
  };

  const entries: Entry[] = [];
  for (const [list, isTarget] of [[targets, true], [related, false]] as const) {
    for (const decision of list) {
      const entry: Entry = { row: decision.row as AmazonSheetRow, transaction: decision.transaction, decision, target: isTarget, documents: [] };
      try {
        const docs: LoadedDocument[] = [];
        for (const orderId of decision.transaction.orderIds) {
          if (!D01_ORDER_ID.test(orderId)) docs.push(...(await once(loads, orderId, () => amazon.loadOrderDocuments(orderId))));
        }
        entry.documents = collapse(docs);
        entries.push(entry);
      } catch (err) {
        out.notLoaded.push(...decision.transaction.orderIds);
        fail(entry, err);
      }
    }
  }

  // 6. Choose.
  const chosen = entries.map((e) => chooseDocument(e.transaction, e.documents));
  const shared = shareEqualDocuments(entries.map((e, i) => ({ row: e.row, transaction: e.transaction, documents: e.documents, choice: chosen[i]! })));
  const choices = summaryForLeftoverCharge(entries.map((e, i) => ({ transaction: e.transaction, documents: e.documents, choice: shared[i]! })), transactions);
  // Proposed only, for the report: these charges still go to Needs you below.
  out.combinations = proposeCombinations(entries.map((e, i) => ({ row: e.row, transaction: e.transaction, documents: e.documents, choice: choices[i]!, open: e.target })));
  const print = (entry: Entry): boolean => entry.target && opts.downloadSummaries;

  // A combined document is merged once, however many rows choose it. Targets come first, so a filled
  // row sharing the set reuses the merged document.
  const merged = new Map<string, Promise<LoadedDocument>>();
  const combine = (parts: LoadedDocument[], merge: Merging | undefined): Promise<LoadedDocument> => {
    const named = combinedDocument(parts);
    if (!merge) return merged.get(named.id) ?? Promise.resolve(named);
    let promise = merged.get(named.id);
    if (!promise) {
      promise = mergeParts(named, parts, merge);
      merged.set(named.id, promise);
    }
    return promise;
  };

  const prepared: Prepared[] = [];
  for (const [i, entry] of entries.entries()) {
    const choice = choices[i]!;
    if (choice.kind === "ambiguous-invoice") {
      if (entry.target) needsYou.push({ kind: "ambiguous-invoice", row: entry.row, orderIds: entry.transaction.orderIds, candidates: choice.candidates });
    } else if (choice.kind === "no-document") {
      if (entry.target) needsYou.push({ kind: "no-document", row: entry.row, orderIds: entry.transaction.orderIds });
    } else if (choice.kind === "combined") {
      try {
        const parts = choice.documents as LoadedDocument[];
        const document = await combine(parts, entry.target ? opts.merge : undefined);
        prepared.push({ entry, document, flag: null, label: null, choice, parts: parts.length });
      } catch (err) {
        fail(entry, err);
      }
    } else if (choice.kind === "prime") {
      const orderIds = entry.transaction.orderIds;
      if (orderIds.length !== 1 || !D01_ORDER_ID.test(orderIds[0]!)) {
        fail(entry, new Error(`A Prime or digital charge must have exactly one D01- order, got ${orderIds.join(", ")}`));
        continue;
      }
      const orderId = orderIds[0]!;
      try {
        const document = print(entry) ? await once(summaries, orderId, () => amazon.downloadSummary(orderId)) : summaryOf(orderId);
        const label = entry.transaction.descriptor === PRIME_DESCRIPTOR ? "prime" : "digital";
        prepared.push({ entry, document, flag: null, label, choice });
      } catch (err) {
        fail(entry, err);
      }
    } else {
      let document = choice.document as LoadedDocument;
      try {
        if (print(entry) && document.kind === "order-summary") {
          const orderId = document.orderId;
          document = await once(summaries, orderId, () => amazon.downloadSummary(orderId));
        }
        const before = shared[i]!;
        if (before.kind === "ambiguous-invoice") {
          // A leftover charge (summaryForLeftoverCharge). A printed summary must account for exactly the
          // order's collected charges, else a charge outside the collection window went unseen.
          if (print(entry) && document.totalCents !== orderChargesCents(transactions, document.orderId)) {
            needsYou.push({ kind: "ambiguous-invoice", row: entry.row, orderIds: entry.transaction.orderIds, candidates: before.candidates });
            continue;
          }
          // The summary's items are the whole order's, not this charge's.
          document = { ...document, items: null };
        }
        prepared.push({ entry, document, flag: choice.flag, label: null, choice: { ...choice, document } });
      } catch (err) {
        fail(entry, err);
      }
    }
  }

  // Shared invoices are counted over charges only, so a refund that falls back to the purchase
  // invoice does not inflate the group.
  out.gaps = sharedInvoiceGaps(prepared.filter((p) => p.entry.transaction.kind === "charge").map((p) => ({ row: p.entry.row, transaction: p.entry.transaction, choice: p.choice })));

  // Name. One group per document.
  const groups = new Map<string, Prepared[]>();
  for (const p of prepared) {
    const key = amazonDocKey(p.document.orderId, p.document.id);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  for (const [key, members] of groups) {
    const memberTargets = members.filter((m) => m.entry.target);
    if (memberTargets.length === 0) continue;
    const charges = members.filter((m) => m.entry.transaction.kind === "charge");
    const basis = (charges.length > 0 ? charges : members).map((m) => m.entry.row);
    const document = members[0]!.document;

    const parts = members[0]!.parts;
    const named = nameDocument(basis, document.totalCents, parts, opts);
    if (!named) {
      for (const m of memberTargets) {
        if (document.totalCents === null) needsYou.push({ kind: "shared-total-unknown", row: m.entry.row, orderId: document.orderId, charges: charges.length });
        else fail(m.entry, new Error(`Order ${document.orderId}: ${members.length} rows share its ${document.kind.replace("-", " ")}, whose total is ${formatMoney(document.totalCents)}, so nothing was attached; check the order on Amazon`));
      }
      continue;
    }

    for (const m of memberTargets) {
      out.proposals.push({
        row: m.entry.row,
        decision: m.entry.decision,
        document: m.document,
        key,
        ...named,
        case: caseOf(m, charges.length),
        flag: m.flag,
        charges: charges.length,
        ...(parts === undefined ? {} : { parts }),
      });
    }
  }
  out.proposals.sort((a, b) => byRowOrder(a.row, b.row));
  return out;
}

/** Where a combined document's PDF is made: in its order's folder, beside the documents it joins. */
function mergedPath(named: LoadedDocument, into: string): string {
  return join(into, named.orderId, `${named.id}.pdf`);
}

async function mergeParts(named: LoadedDocument, parts: readonly LoadedDocument[], merge: Merging): Promise<LoadedDocument> {
  const missing = parts.find((p) => p.localPath === null);
  if (missing) throw new Error(`Order ${missing.orderId}: the ${missing.kind} was not downloaded`);
  const outPath = mergedPath(named, merge.into);
  const { md5 } = await merge.pdfs(parts.map((p) => p.localPath!), outPath);
  return { ...named, localPath: outPath, md5 };
}

/** What a filled charge covers: the items with their discount shares and the Details note. Null when unknown or when several charges share the document. */
function itemsOf(p: FilingProposal): { items: ChargeItem[]; note: string | null } | null {
  const found = p.document.items;
  if (!found || p.charges >= 2) return null;
  try {
    return { items: chargeItems(found), note: itemsNote(found) };
  } catch {
    return null; // a discount with nothing to share it over
  }
}

function caseOf(p: Prepared, charges: number): CaseLabel {
  if (p.label) return p.label;
  if (p.choice.kind === "combined") return "combined";
  if (p.flag === "refund-fallback") return "refund-fallback";
  if (p.entry.transaction.kind === "refund") return "refund";
  if (p.flag === "no-seller-invoice") return "no-seller-invoice";
  if (charges >= 2) return "shared-invoice";
  return p.entry.decision.how;
}

/** The sum of the collected charges of one order, as a positive number of cents. */
function orderChargesCents(transactions: readonly AmazonTransaction[], orderId: string): number {
  return transactions.filter((t) => t.kind === "charge" && t.orderIds.includes(orderId)).reduce((sum, t) => sum + Math.abs(t.amountCents), 0);
}

/** The order summary of a D01- order of a row that is already filled: only its identity matters. */
function summaryOf(orderId: string): LoadedDocument {
  return { id: "order-summary", orderId, kind: "order-summary", totalCents: null, localPath: null };
}

/**
 * One transaction's documents across its orders. A bundled PDF listed in several orders is one document,
 * kept under the smallest order ID so every row names it the same way. Order summaries are per order.
 */
function collapse(documents: readonly LoadedDocument[]): LoadedDocument[] {
  const byKey = new Map<string, LoadedDocument>();
  for (const doc of documents) {
    const key = doc.kind === "order-summary" ? `${doc.orderId}/order-summary` : `${doc.kind}/${doc.id}`;
    const seen = byKey.get(key);
    if (!seen || doc.orderId < seen.orderId) byKey.set(key, doc);
  }
  return [...byKey.values()];
}

function byRowOrder(a: SheetRow, b: SheetRow): number {
  return compareDates(a.date!, b.date!) || (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0) || a.rowIndex - b.rowIndex;
}
