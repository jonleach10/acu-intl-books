// Reading the receipts as a step of a run: every open receipt gets its text, on this Mac, its bank line, and the one item
// it becomes. The caller builds the ports and stores the items. The step writes nothing to Google, files nothing and stores
// no reading: the admin's click does that. So a preview is the same step, whose caller stores nothing.
//
// Each receipt is read and kept before the next, so a Stop loses none, and the next run goes on with the others. They are
// judged at the end, together, since two of them may want one bank line. One that a Stop left isn't among them: nothing is
// said of it, and its item, if it has one, stays as it is.
//
// Every open receipt ends with an item, also one nobody could read: one that is told nowhere is lost. What the Mac or Drive
// only failed at this time takes no item's place, since the next run may do better.
//
// With a file step after it (`fileStepFollows`), it leaves a receipt that is to be filed on a line a person named to that
// one, which alone can tell that the line is gone. What it says of any other goes before what the file step would.

import type { CalendarDate } from "../../shared/dates";
import { oldestYearOf } from "../../shared/finance-sheets/list";
import { type ItemLine, stateOf } from "../../shared/items/line";
import type { Program } from "../../shared/program";
import type { VendorNames } from "../../shared/reading/free/vendors";
import type { Step } from "../../shared/run-steps";
import { withoutCopies } from "./copies";
import {
  type KnownReceipt,
  KnownReceipts,
  type KnownReceiptsPorts,
  type OpenReceipt,
  openReceipts,
  type ReceiptText,
} from "./known-receipts";
import { readingOf } from "./manifest";
import { planReadingItems, type ReadingItemPlan } from "./reading-items";
import type { LoadedScans, ScanNoteKind, ScanStore } from "./scans";
import { type ImportRecord, type LinesPort, readSheetLines } from "./sheet-lines";

/** What the step takes of a load, so that the loads of several years can be given as one. */
export type ScansToRead = Pick<
  LoadedScans,
  "manifest" | "notes" | "named" | "beside" | "readBy" | "settled" | "files" | "cameIn"
>;

export interface ReadingStepPorts extends KnownReceiptsPorts {
  scans: Pick<ScanStore, "localFile"> & { load(): Promise<ScansToRead> };
  /** The open finance sheets, one a year. */
  sheets: readonly LinesPort[];
  /** The tool spreadsheet's import record, as the step that files takes it. Absent: each finance sheet's own. */
  importRecord?: () => Promise<ImportRecord>;
  /** Once true, no other receipt is begun, and those read are told. */
  shouldStop?: () => boolean;
  /** The run lock's. Once true, no other receipt is begun, and nothing is told: another run may be writing. */
  lockLost?: () => boolean;
}

export interface ReadingStepOptions {
  program: Program;
  rules: readonly VendorNames[];
  /** The day each scan reached the inbox, by file ID, for those where it is known. */
  arrived: ReadonlyMap<string, CalendarDate>;
  /** The Needs attention tab's lines, as `ReadingItemsInput.stored` says. */
  stored: readonly ItemLine[];
  today: CalendarDate;
  /** The run files receipts after this step. Without it, a receipt left to that step would be told nowhere. */
  fileStepFollows?: true;
}

export interface ReadingStepResult extends ReadingItemPlan {
  /**
   * The receipts this step has said what they are, by their first page's file ID. A run that files receipts after it gives
   * these to the step that does as its `unread`, so that a receipt has one item.
   */
  told: string[];
}

const PAGE_MISSING = "A page of this receipt is missing. Put it in the receipts inbox, or this receipt can't be filed.";

export const READING_STEP = "Reading new scans";

/** The step. `give` gets the items before the step ends, but not once the lock is lost; after a preview, it stores nothing. */
export function readingStep(
  ports: ReadingStepPorts,
  opts: ReadingStepOptions,
  give: (result: ReadingStepResult) => Promise<void>,
): Step {
  return {
    name: READING_STEP,
    async run(ctx) {
      const { program, today } = opts;
      const receipts = new KnownReceipts(ports);
      const loaded = await ports.scans.load();
      const { whole, incomplete, copies, onLine, halfMoved } = sorted(loaded);
      const isLockLost = (): boolean => ports.lockLost?.() ?? false;

      // First, so that the count is of what there is to do now.
      const toRead: OpenReceipt[] = [];
      for (const receipt of whole) if ((await receipts.kept(receipt)) === null) toRead.push(receipt);
      // Those on the list go last. One the Mac or Drive failed at is tried again in every run, and would else come before
      // the new ones each time, so that runs which are stopped early got no further.
      const isListed = listed(opts.stored);
      toRead.sort((a, b) => Number(isListed(a)) - Number(isListed(b)));
      const notFetched: KnownReceipt[] = [];
      let notReached: OpenReceipt[] = [];
      for (const [i, receipt] of toRead.entries()) {
        if (isLockLost() || (ports.shouldStop?.() ?? false)) {
          notReached = toRead.slice(i);
          break;
        }
        ctx.progress(i + 1, toRead.length, "receipt");
        const text = await receipts.read(receipt);
        if (!text.ok && text.why === "not-fetched") notFetched.push(unread(receipt, text));
      }

      // The sheets last, so that a bank line that came in meanwhile is seen. One after the other, in the years' order.
      const lines = [];
      if (whole.length > 0) {
        const record = (await ports.importRecord?.()) ?? null;
        for (const sheet of ports.sheets) lines.push(...(await readSheetLines(sheet, program, record)));
      }
      const { named } = loaded;
      const oldestYear = oldestYearOf(program.financeSheets);
      const context = { rules: opts.rules, personalCards: program.personalCards, today, oldestYear, named };
      // All together, also those to be filed: they want their lines too.
      const known = (await receipts.lines(whole, lines, context)).filter(
        (k) => !(opts.fileStepFollows && isToBeFiled(k.receipt, loaded)),
      );

      const say = (key: string, n: number, line: string): void => {
        if (n === 0) return;
        ctx.count(key, n);
        ctx.line(line);
      };
      const read = known.filter((k) => k.text.ok).length;
      const withLine = known.filter((k) => k.answer === "suggested").length;
      const couldntRead = known.length - read;
      ctx.count("read", read);
      ctx.line(`${receiptCount(read)} read`);
      say("withLine", withLine, `${withLine} with a bank line`);
      say("toLookAt", read - withLine, `${read - withLine} to look at`);
      say("couldntRead", couldntRead, `${receiptCount(couldntRead)} couldn't be read`);
      const missed = notFetched.length;
      say("notFetched", missed, `${receiptCount(missed)} not fetched from Drive: The next run tries again`);
      const left = notReached.length;
      say("notReached", left, `${receiptCount(left)} left for the next run`);
      say("pageMissing", incomplete.length, `${receiptCount(incomplete.length)} left out: A page is missing`);
      say("onLine", onLine, `${receiptCount(onLine)} left out: Already on a bank line, though still in the inbox`);
      say("sameFile", copies.length, `${receiptCount(copies.length)} left out: The same file as another receipt`);
      // A photo, say. It is no scan to the app, so nothing else speaks of it.
      const notPdf = loaded.notes.filter((n) => n.kind === "not-a-pdf").length;
      say(
        "notPdf",
        notPdf,
        `${notPdf} ${notPdf === 1 ? "file" : "files"} in the inbox left out: Only a PDF can be read`,
      );

      const told = [...known, ...notFetched, ...incomplete];
      // While the one that stays has no item yet, its copy keeps its own, or neither would be on the list.
      const notYet = new Set(notReached.map((r) => r.entry.md5));
      const items = planReadingItems({
        manifest: loaded.manifest,
        known: told,
        noted: loaded.notes.map((n) => n.fileId),
        copies: new Set(copies.flatMap(({ entry }) => (notYet.has(entry.md5) ? [] : [entry.fileId]))),
        arrived: opts.arrived,
        // The plan would take a receipt for filed by its first page alone, and nobody would hear of the others again.
        stored: opts.stored.filter(
          (l) => !(l.known && l.key.subject.type === "file" && halfMoved.has(l.key.subject.fileId)),
        ),
        today,
        inbox: program.receiptsInboxFolder,
        formats: program,
      });
      if (!isLockLost()) await give({ ...items, told: told.map((k) => k.receipt.entry.fileId) });
    },
  };
}

/** The open receipts: whole ones, those with a page missing, and how many have their line already. */
function sorted(loaded: ScansToRead): {
  whole: OpenReceipt[];
  incomplete: KnownReceipt[];
  /** Those left out because another one is the same file. */
  copies: readonly OpenReceipt[];
  onLine: number;
  /** Those whose first page is filed, with another still in the inbox: their filing stopped between two moves. */
  halfMoved: ReadonlySet<string>;
} {
  const { manifest, notes } = loaded;
  const isNoted = ({ pages }: OpenReceipt, kinds: readonly ScanNoteKind[]): boolean =>
    notes.some((n) => kinds.includes(n.kind) && pages.some((page) => page.fileId === n.fileId));
  const { receipts, copies } = withoutCopies(openReceipts(manifest, loaded), [loaded]);
  const open = receipts.filter((r) => !isNoted(r, ["row-outside-month", "pages-on-row"]));
  const isIncomplete = (r: OpenReceipt): boolean => isNoted(r, ["page-unlinked", "pages-missing"]);
  const inInbox = new Set(manifest.entries.flatMap((e) => (e.status === "new" ? [e.driveName] : [])));
  const halfMoved = manifest.entries.filter((e) => e.status === "filed" && e.parts?.some((name) => inInbox.has(name)));
  return {
    whole: open.filter((r) => !isIncomplete(r)),
    // The other Mac may be saving its pages just now, so this may change too.
    incomplete: open
      .filter(isIncomplete)
      .map((r) => unread(r, { ok: false, why: "page-missing", message: PAGE_MISSING, mayChange: true })),
    copies,
    onLine: receipts.length - open.length + halfMoved.length,
    halfMoved: new Set(halfMoved.map((e) => e.fileId)),
  };
}

/** Whether a receipt has an item that is open or was dismissed. */
function listed(stored: readonly ItemLine[]): (receipt: OpenReceipt) => boolean {
  const files = new Set(
    stored.flatMap((l) =>
      l.known && l.key.subject.type === "file" && stateOf(l) !== "closed" ? [l.key.subject.fileId] : [],
    ),
  );
  return ({ entry }) => files.has(entry.fileId);
}

const unread = (receipt: OpenReceipt, text: ReceiptText): KnownReceipt => ({
  receipt,
  text,
  answer: null,
  lines: [],
  mayChange: true,
});

/** The file step puts it on its named line, or says that the line is gone, once every page has a reading. */
const isToBeFiled = ({ entry, pages }: OpenReceipt, { named }: ScansToRead): boolean =>
  named.has(entry.fileId) && pages.every((page) => readingOf(page) !== null);

function receiptCount(n: number): string {
  return `${n} ${n === 1 ? "receipt" : "receipts"}`;
}
