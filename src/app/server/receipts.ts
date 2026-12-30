// The program's receipts for the app's pages: one look at Drive, the finance sheets, the vendor rules and the needs-attention
// list, kept so that the admin can go through a pile without waiting for Google at each receipt.
//
// - For a minute a look is used as it is. After that a page is still answered from it, at once, and the next look is made
//   behind it. After five minutes a page waits for a new one.
// - So a page can be a little old. That is safe: it writes nothing, and an action looks for itself before it writes. Only the
//   vendor rules and the import record does it take from a look, and never from one that has them for five minutes.
// - What the app itself changed is never answered from a look made before: a new one is begun at once, and whoever asks for
//   what was touched waits for it. The others don't.
// - The receipt after the one shown is fetched, read and drawn ahead.

import { join } from "node:path";
import { oldestYearOf } from "../../shared/finance-sheets/list";
import { eachOpenedMonth, NoFinanceSheets } from "../../shared/finance-sheets/open";
import { bankLineKey } from "../../shared/items/key";
import type { Program } from "../../shared/program";
import type { RuleBook } from "../../shared/rules/read";
import {
  type ClickOn,
  readImportRecord,
  type ReceiptLook,
  ReceiptLooker,
  ReceiptNotFetched,
  type ReceiptsOnThisMac,
  type SheetLine,
} from "../../tools/receipts-inbox/receipt-look";
import type { FoundBankLines, LineOffer, ReceiptLineName, ScanDetail, WaitingReceipts } from "../api";
import { asideOn, type ForClick, offerOn, restOn } from "./file-receipt";
import { planItems } from "./items";
import { dayOf } from "./month-tabs";
import type { ToolSeen } from "./program-source";
import { monthTwiceWords, olderReceipts, receiptIn, receiptPage, receiptPile, searchLines } from "./receipt-page";
import { NO_RULES, type RuleLists, ruleListsIn } from "./rules-in";
import type { RunDeps } from "./runs";
import type { StoredItems } from "./stored-items";
import { CHECK_WRITE, readOnlyPorts } from "./work-ports";

export type { ReceiptsOnThisMac };

const FRESH_MS = 60_000;
const KEPT_MS = 5 * 60_000;
/** A file that isn't in a look this old may have come in since, and a list it couldn't read may be back. */
const MISSED_MS = 5_000;

export const NO_FINANCE_SHEET = "The app can't tell which finance sheets to read. Call support.";
const LIST_UNREAD = "The Needs attention tab can't be read, so there may be receipts that aren't here.";
const NO_LIST = "No run has looked through the receipts yet.";
export const NO_FILING = "Nothing can be filed while the Needs attention tab can't be read.";

/** What a request asks for a receipt with. */
export interface ReceiptsAsked {
  program: Program;
  tool: ToolSeen;
  /** Reads the Needs attention tab. */
  stored: () => Promise<StoredItems>;
}

/**
 * What changed: a receipt, and the bank line a click put it on, or no line for one it set aside or put on the Cash tab. Null
 * when that may be any: after an undo, or when a click found that something wasn't as the pages have it.
 */
export type Touched = { scan: string; line: ReceiptLineName | null } | null;

/** What filing a receipt on the Cash tab is planned with, as the pages have it. The Cash tab is read for each plan. */
export interface CashLook extends Pick<ForClick["on"], "years" | "contents"> {
  rules: RuleBook["table"];
  categories: RuleLists["categories"];
  /** Why nothing can be filed now; null when it can. */
  why: string | null;
}

/** Everything read at one time. */
interface Read {
  /** When it was begun, and how many clicks there had been. */
  at: number;
  clicks: number;
  /** How often `readAfresh` had been asked for. */
  afresh: number;
  look: ReceiptLook;
  rules: RuleBook["table"];
  categories: RuleLists["categories"];
  /** When they and the look's import record were read: a look for a click takes the last look's. */
  rulesAt: number;
  stored: StoredItems;
  pile: Omit<WaitingReceipts, "missing">;
}

interface Kept {
  program: Program;
  looker: Promise<ReceiptLooker>;
  now: Read | null;
  /** The look being made, and the one that waits for its end: they are made one at a time. */
  making: { clicks: number; read: Promise<Read> } | null;
  waiting: Promise<Read> | null;
}

export class AppReceipts {
  private kept: Kept | null = null;
  private clicks = 0;
  private afresh = 0;
  /**
   * What each click of this launch touched. None is dropped once a new look has it: a request that began on the look before
   * may still be at work, and has to see that it was touched.
   */
  private touched: { click: number; what: Touched }[] = [];
  /** The app has the click that sets a receipt aside. Its route says so, and until then no page offers it. */
  canSetAside = false;
  /** The same for the click that files a receipt on the Cash tab. */
  canFileOnCash = false;

  constructor(
    private readonly onMac: ReceiptsOnThisMac,
    private readonly depsFor: (program: Program) => RunDeps,
  ) {}

  /** The receipts that wait, in the order to go through them. */
  waiting(asked: ReceiptsAsked): Promise<WaitingReceipts> {
    return this.with(asked, null, async (first) => {
      let read = first;
      while (read.clicks < this.clicks) read = await this.since(asked, this.clicks);
      const { stored, pile, look } = read;
      const missing = stored.missing === null ? null : stored.unread ? LIST_UNREAD : NO_LIST;
      const twoFolders = look.monthsTwice.map(monthTwiceWords);
      return { ...pile, missing, ...(twoFolders.length === 0 ? {} : { twoFolders }) };
    });
  }

  /** One receipt's page; null for a file that isn't a PDF in the program's folders. */
  page(asked: ReceiptsAsked, fileId: string): Promise<ScanDetail | null> {
    return this.with(asked, fileId, async (first) => {
      const { read, found: detail } = await this.upToDate(
        asked,
        first,
        (look) => this.pageFrom(look, asked, fileId),
        (shown) => {
          const { files = [], on = null, bank = null } = shown ?? {};
          return this.touching([...(on === null ? [] : [on]), ...(bank?.lines ?? [])], [fileId, ...files]);
        },
      );
      if (detail === null) return null;
      const { receipts } = read.pile;
      const next = receipts[receipts.findIndex((r) => r.scan === detail.id) + 1];
      if (next) void read.look.warm(next.scan);
      return detail;
    });
  }

  /** One page of it as a picture, from 1: "none" when there is no such receipt or page, null when the Mac can't draw it. */
  picture(asked: ReceiptsAsked, fileId: string, page: number): Promise<Uint8Array | "none" | null> {
    return this.with(asked, fileId, async ({ look }) => {
      const files = look.filesWith(fileId);
      return files === null ? "none" : look.page(files, page);
    });
  }

  /**
   * The bank lines a search finds, for a receipt that is there; null when it isn't. `onlyTaken`: those that have a
   * receipt's file, which this one may be a copy of.
   */
  lines(asked: ReceiptsAsked, fileId: string, typed: string, onlyTaken = false): Promise<FoundBankLines | null> {
    const search = ({ look }: Read): FoundBankLines | null => {
      if (!look.has(fileId)) return null;
      // A copy is told of the open years' receipts.
      const among = onlyTaken ? look.openLines.filter((l) => l.receipt !== null) : look.lines;
      return searchLines(among, typed, (line) => look.sheetYear(line), asked.program);
    };
    return this.with(asked, fileId, async (first) => {
      const { found } = await this.upToDate(asked, first, search, (shown) => this.touching(shown?.lines ?? []));
      return found;
    });
  }

  pdf(asked: ReceiptsAsked, fileId: string): Promise<Uint8Array | null> {
    return this.with(asked, fileId, ({ look }) => look.pdf(fileId));
  }

  /** What filing it on this line would do; null for a receipt that isn't there. */
  offer(asked: ReceiptsAsked, fileId: string, line: ReceiptLineName): Promise<LineOffer | null> {
    const find = async (read: Read) => ({
      files: read.look.filesWith(fileId) ?? [fileId],
      offer: read.look.has(fileId) ? await offerFrom(read, fileId, line) : null,
    });
    return this.with(asked, fileId, async (first) => {
      const { found } = await this.upToDate(asked, first, find, ({ files }) => this.touching([line], files));
      return found.offer;
    });
  }

  /**
   * What a click that files looks by, or with no `line`, one that sets aside. The vendor rules and the import record are a
   * look's, and what they make of the receipt is stored, so it is never one from before a rule was changed here, nor one
   * that has them from five minutes ago. When they make something else of it than was shown, the mark says so. All else the
   * click reads for itself.
   */
  async forClick(
    asked: ReceiptsAsked,
    { scan, line }: { scan: string; line?: ReceiptLineName },
    click: Pick<ClickOn, "ports" | "tool">,
  ): Promise<ForClick> {
    const { now: shown } = this.keptFor(asked);
    const { read, on } = await this.clickOn(asked, click);
    const from = shown ?? read;
    const offered = line === undefined ? await this.asideFrom(from, scan) : (await offerFrom(from, scan, line)).offer;
    return { on, offered: offered?.mark ?? null };
  }

  /** The same for a click that files on the Cash tab. The app has the plan that was shown, so there is no offer to compare. */
  async forCashClick(asked: ReceiptsAsked, click: Pick<ClickOn, "ports" | "tool">): Promise<ForClick["on"]> {
    return (await this.clickOn(asked, click)).on;
  }

  private async clickOn(asked: ReceiptsAsked, { ports, tool }: Pick<ClickOn, "ports" | "tool">) {
    const read = await this.forWrite(asked);
    const mergedDir = join(this.depsFor(asked.program).workFolder, "receipts", "combined");
    const production = tool.isProduction;
    const on = await read.look.forClick({ ports, tool, production, aliases: read.rules, mergedDir });
    return { read, on };
  }

  /**
   * What filing it on the Cash tab is planned with; null for a receipt that isn't there. The scans are the look's, so asking
   * again as the admin types costs no more than a read of the Cash tab.
   */
  cashLook(asked: ReceiptsAsked, fileId: string): Promise<CashLook | null> {
    return this.with(asked, fileId, async (first) => {
      const { read, found: files } = await this.upToDate(
        asked,
        first,
        ({ look }) => look.filesWith(fileId),
        (its) => this.touching([], its ?? [fileId]),
      );
      if (files === null) return null;
      const { look, rules, categories, stored } = read;
      const { on, years: looked } = look.forFiling(stored.lines, rules);
      const years = looked.map(({ of, loaded }) => {
        const asLooked = async () => loaded;
        const localFile: typeof of.scans.localFile = (entry) => of.scans.localFile(entry);
        const knows: typeof of.scans.knows = (...asked) => of.scans.knows(...asked);
        const fileOutside: typeof of.scans.fileOutside = (...asked) => of.scans.fileOutside(...asked);
        return { ...of, scans: { load: asLooked, loadInbox: asLooked, localFile, knows, fileOutside } };
      });
      const why = stored.missing === null ? null : NO_FILING;
      return { years, contents: on.contents, rules, categories, why };
    });
  }

  /** The look there is when a write may rest on it, else a new one. A look begun after the click always may. */
  private async forWrite(asked: ReceiptsAsked): Promise<Read> {
    const oldest = this.ms(asked) - KEPT_MS;
    try {
      let read = this.keptFor(asked).now;
      while (read === null || read.afresh < this.afresh || read.rulesAt <= oldest)
        read = await this.nextLook(this.keptFor(asked), asked);
      return read;
    } catch (err) {
      this.kept = null;
      throw err;
    }
  }

  /** What it can be set aside with; null too without the needs-attention list, as for an offer. */
  private async asideFrom(
    { look, rules, stored }: Pick<Read, "look" | "rules" | "stored">,
    scan: string,
  ): Promise<ScanDetail["aside"]> {
    if (!this.canSetAside || stored.missing !== null) return null;
    return asideOn(look.forFiling(stored.lines, rules), scan);
  }

  private async pageFrom(read: Read, { program }: ReceiptsAsked, fileId: string) {
    const { look, rules, stored } = read;
    const facts = await look.receipt(fileId);
    if (facts === null) return null;
    const { known, files, on, entry, isOpen } = facts;
    const offers = (known?.lines ?? []).map(({ line }) => offerFrom(read, files[0], nameIn(look, line)));
    const canFinish = on !== null && entry !== null && stored.missing === null;
    const finish = canFinish ? await restOn(look.forFiling(stored.lines, rules), files[0], nameIn(look, on)) : null;
    const aside = await this.asideFrom(read, files[0]);
    const page = receiptPage({
      facts,
      offers: await Promise.all(offers),
      finish,
      // One that isn't on the list, since another receipt is the same file, needs nobody.
      aside: isOpen || aside?.rest ? aside : null,
      pages: await look.pageCount(facts.files),
      lines: look.lines,
      sheetYear: (line) => look.sheetYear(line),
      rules,
      items: stored.lines,
      program,
      today: look.today,
    });
    return isOpen && this.canFileOnCash ? { ...page, canGoOnCash: true as const } : page;
  }

  /**
   * The app has just filed a receipt, set one aside or taken one back, or was told that one changed. It begins a new look and
   * waits for nothing.
   */
  changed(asked: ReceiptsAsked, what: Touched): void {
    this.touched.push({ what, click: ++this.clicks });
    // Whoever needs it is told when it fails.
    if (this.kept?.program === asked.program) this.since(asked, this.clicks).catch(() => undefined);
  }

  /**
   * Nothing read before now is used again, the vendor rules and the import record neither: a run of this app's has ended, or
   * a rule was changed. The next one who asks begins a new look.
   */
  readAfresh(): void {
    this.afresh++;
    this.touched.push({ what: null, click: ++this.clicks });
  }

  /**
   * What `find` gives from a look begun after the last click that touched it, which `lastClick` says of what was found.
   * Another click can come while a look is waited for, so it is asked again each time.
   */
  private async upToDate<T>(
    asked: ReceiptsAsked,
    first: Read,
    find: (read: Read) => T | Promise<T>,
    lastClick: (found: T) => number,
  ): Promise<{ read: Read; found: T }> {
    for (let read = first; ;) {
      const found = await find(read);
      const click = lastClick(found);
      if (click <= read.clicks) return { read, found };
      read = await this.since(asked, click);
    }
  }

  /** The last click that touched one of these lines or files; 0 when none did. */
  private touching(lines: readonly ReceiptLineName[], files: readonly string[] = []): number {
    const isTouched = (what: Touched): boolean =>
      what === null ||
      files.includes(what.scan) ||
      lines.some((l) => l.year === what.line?.year && l.key === what.line.key);
    return Math.max(0, ...this.touched.flatMap(({ what, click }) => (isTouched(what) ? [click] : [])));
  }

  /**
   * After a failure nothing is kept: the next request opens Drive and the sheets again. One receipt that couldn't be fetched
   * is no such failure.
   */
  private async with<T>(asked: ReceiptsAsked, fileId: string | null, use: (read: Read) => Promise<T>): Promise<T> {
    try {
      let read = await this.latest(asked);
      const isMissed = fileId === null ? read.stored.unread : !read.look.has(fileId);
      if (isMissed && this.ms(asked) - read.at >= MISSED_MS) read = await this.nextLook(this.keptFor(asked), asked);
      return await use(read);
    } catch (err) {
      if (!(err instanceof ReceiptNotFetched)) this.kept = null;
      throw err;
    }
  }

  private async latest(asked: ReceiptsAsked): Promise<Read> {
    const kept = this.keptFor(asked);
    const age = kept.now === null ? Infinity : this.ms(asked) - kept.now.at;
    if (kept.now === null || age >= KEPT_MS) return this.nextLook(kept, asked);
    // The one there is still good for a while, and the request that has to wait for a new one says what is wrong.
    if (age >= FRESH_MS) this.nextLook(kept, asked).catch(() => undefined);
    return kept.now;
  }

  /** A look begun after that many clicks. */
  private since(asked: ReceiptsAsked, clicks: number): Promise<Read> {
    const kept = this.keptFor(asked);
    if (kept.now !== null && kept.now.clicks >= clicks) return Promise.resolve(kept.now);
    if (kept.making !== null && kept.making.clicks >= clicks) return kept.making.read;
    return this.begin(kept, asked);
  }

  /** The look that comes next, whoever asked for it. */
  private nextLook(kept: Kept, asked: ReceiptsAsked): Promise<Read> {
    return kept.waiting ?? kept.making?.read ?? this.begin(kept, asked);
  }

  /** A look that begins once the one being made is over; the one that waits for that already, if there is one. */
  private begin(kept: Kept, asked: ReceiptsAsked): Promise<Read> {
    return (kept.waiting ??= (async () => {
      await kept.making?.read.catch(() => undefined);
      kept.waiting = null;
      const { clicks } = this;
      const read = this.read(kept, asked, clicks);
      kept.making = { clicks, read };
      try {
        return (kept.now = await read);
      } finally {
        kept.making = null;
      }
    })());
  }

  private async read(kept: Kept, asked: ReceiptsAsked, clicks: number): Promise<Read> {
    const { program } = asked;
    const { unlogged, targets } = this.depsFor(program);
    const at = this.ms(asked);
    const looker = await kept.looker;
    const today = dayOf(unlogged.now());
    // A click changes no rule and imports nothing, and those take up to three of a look's six reads of the sheets: Google
    // gives a person 60 a minute.
    const { now: last } = kept;
    const { afresh } = this;
    const isForClick = last !== null && clicks > last.clicks && afresh === last.afresh && at - last.rulesAt < KEPT_MS;
    const rulesAt = isForClick ? last.rulesAt : at;
    const openTool = () => unlogged.openSheets(targets().tool);
    const tabs = asked.tool.state === "seen" ? asked.tool.tabs : null;
    const readingRules = isForClick
      ? Promise.resolve({ table: last.rules, categories: last.categories })
      : tabs === null
        ? Promise.resolve(NO_RULES)
        : openTool().then(ruleListsIn);
    const readingRecord = isForClick ? Promise.resolve(last.look.record) : readImportRecord(tabs ?? [], openTool);
    let items: ReturnType<typeof itemsRead> | null = null;
    const itemsRead = async () => {
      const stored = await asked.stored();
      // Only the order of the receipts is wanted, which no month's tab changes.
      const { open } = planItems({ monthTabs: [], cashTabs: [], lines: stored.lines, program, today });
      return { stored, open, onList: new Set(open.flatMap(({ id }) => (id === null ? [] : (receiptIn(id) ?? [])))) };
    };
    const readItems = () => (items ??= itemsRead());
    const [{ table: rules, categories }, look] = await Promise.all([
      readingRules,
      looker.look(
        readingRules.then((r) => ({
          rules: r.table.vendors,
          personalCards: program.personalCards,
          today,
          oldestYear: oldestYearOf(program.financeSheets),
        })),
        readingRecord,
        // After the sheets, as the list reads it: an item a run raised for a line that was just read is then there.
        async () => (await readItems()).onList,
      ),
    ]);
    const { stored, open, onList } = await readItems();
    const older = olderReceipts(stored.lines, today);
    const found = await look.findLines();
    const toFinish = new Set(look.halfOnCash());
    for (const scan of onList) {
      const on = look.lineToFinish(scan);
      // As its page offers it: the screen takes one that has nothing to click off the list by itself.
      const isHalfFiled =
        on !== null && (await restOn(look.forFiling(stored.lines, rules), scan, nameIn(look, on))) !== null;
      // One that is open isn't set aside, not in part either. Each plan goes through the whole list, and a pile can be long.
      const isHalfAside = !found.has(scan) && !!(await this.asideFrom({ look, rules, stored }, scan))?.rest;
      if (isHalfFiled || isHalfAside) toFinish.add(scan);
    }
    const pile = receiptPile(open, found, (scan) => toFinish.has(scan), older);
    return { at, clicks, afresh, look, rules, categories, rulesAt, stored, pile };
  }

  private keptFor({ program }: ReceiptsAsked): Kept {
    if (this.kept?.program !== program) {
      this.kept = { program, looker: this.open(program), now: null, making: null, waiting: null };
    }
    return this.kept;
  }

  private async open(program: Program): Promise<ReceiptLooker> {
    const { unlogged, targets, withOpened, workFolder } = this.depsFor(program);
    const ports = readOnlyPorts(unlogged, CHECK_WRITE);
    const { financeSheets, drive } = targets();
    if (financeSheets.length === 0) throw new NoFinanceSheets(NO_FINANCE_SHEET);
    const target = drive();
    const sheets = await Promise.all(
      [...financeSheets, ...eachOpenedMonth(withOpened)].map(async (of) => ({
        ...of,
        sheets: await ports.openSheets(of.target),
      })),
    );
    return new ReceiptLooker(
      { drive: await ports.openDrive(), financeSheets: sheets, onMac: this.onMac, now: () => ports.now() },
      { program, target, localDir: join(workFolder, "receipts") },
    );
  }

  private ms({ program }: ReceiptsAsked): number {
    return this.depsFor(program).unlogged.now().getTime();
  }
}

/** Without the needs-attention list nobody can say what a filing would close, and a click would be refused. */
async function offerFrom({ look, rules, stored }: Read, scan: string, line: ReceiptLineName): Promise<LineOffer> {
  if (stored.missing !== null) return { offer: null, why: NO_FILING };
  return offerOn(look.forFiling(stored.lines, rules), scan, line);
}

const nameIn = (look: ReceiptLook, line: SheetLine): ReceiptLineName => ({
  year: look.sheetYear(line),
  key: bankLineKey(line.subject),
});
