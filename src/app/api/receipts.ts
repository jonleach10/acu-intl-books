// The receipts that wait, one receipt's page, and filing one on its bank line. Re-exported by src/app/api.ts. Every text is
// ready to show, but the IDs, a line's `key`, `paidBy`, `kind`, `mark` and `change`.

/** A receipt that needs the admin. */
export interface WaitingReceipt {
  /** Its Drive file, for GET /api/scans/:id. */
  scan: string;
  /** Its needs-attention item, for GET /api/items/:id. */
  item: string;
  /** "Example Bakery, 05.10.2026, €13.40", or "Scan from 22.10.2026". */
  what: string;
  /**
   * `suggested`: one bank line looks like its own. `look`: the admin has to say which, or what it is, or has to finish a
   * filing that stopped half way: its page then has `finish`.
   */
  group: "suggested" | "look";
  /**
   * Its month is before the last calendar month, so it's in a pile of its own. Never for one with no month, or with a
   * filing to finish.
   */
  isOlder: boolean;
}

/**
 * GET /api/scans. May be up to a few minutes old, but never older than the app's last filing. A 502 with a ScanUnread when
 * it couldn't be read.
 */
export interface WaitingReceipts {
  /**
   * In the order to go through them: `suggested` first, the oldest bank line first, then the list's own order. The older
   * ones come after all the others, with `suggested` first too, and the newest first.
   */
  receipts: WaitingReceipt[];
  /** How many more wait for the bank, and need nothing yet. */
  waiting: number;
  /** Those: another receipt may be a copy of one. Left out when there are none. */
  forBank?: Pick<WaitingReceipt, "scan" | "what">[];
  /** Why there may be more than are here, in one sentence; null when these are all. */
  missing: string | null;
  /** For each month that has two folders in Drive, what to do about it. Not there when none has. */
  twoFolders?: string[];
}

/** A field of a receipt's reading. */
export type ReceiptField = "vendor" | "total" | "date" | "paidBy" | "card" | "kind";

/** What the six fields hold; "" where nothing was found. */
export interface ReceiptFields extends Record<ReceiptField, string> {
  /** "card", "cash", "transfer" or "". */
  paidBy: string;
  /** "receipt", "invoice" or "". */
  kind: string;
}

/** What names a bank line: the year of its finance sheet, and its `key` as `BankLineWords` has it. */
export interface ReceiptLineName {
  year: number;
  key: string;
}

/** A bank line that a receipt can be put on, or that has it. */
export interface ReceiptLine extends ReceiptLineName {
  /** "Example Bakery, 05.10.2026, €13.40". */
  name: string;
  vendor: string;
  date: string;
  /** Money in has a "+" before it. */
  amount: string;
  /** "October 2026". */
  month: string;
  /** "It has a receipt already."; null for a line that has none. */
  taken: string | null;
  /** That receipt's file, for GET /api/scans/:id. Null when the line has none, or something else than a file. */
  takenBy: string | null;
}

/** What of a bank line is on the receipt too. */
export type LineMatch = "amount" | "date" | "time" | "vendor" | "reference";

/** What filing a receipt on a line does, before the click. */
export interface FilingOffer {
  /** Stands for all that was seen of the receipt, its item and the line. The click sends it back as it is. */
  mark: string;
  /**
   * Where the receipt's file goes, for "Files to": the month's folder, by name, and the name it gets there. When the folder
   * has a file of that name already, a number is added to it.
   */
  filesTo: { folder: string; name: string };
  /** What the receipt reads as on that line. The click stores it when nothing was stored before. Never the card. */
  reads: Omit<ReceiptFields, "card">;
  /** What Details gets, after any text already there; null for nothing. */
  note: string | null;
  /** That the receipt replaces an old N/A on the line, in a sentence to read before the click; not there otherwise. */
  replaces?: string;
  /**
   * When the bank's amount isn't the receipt's, so that a reason is needed: whether it can be a tip, which only more can.
   * Null when they are equal, and when the receipt is on the line already, with its reason.
   */
  differs: { tipOffered: boolean } | null;
  /**
   * What the admin still has to give before it can be filed. `total`: that the receipt's total is right, `isTotalRight`.
   * `money-in`: the line is money that came in, and the receipt is for that; `isTotalRight` says both. `month`: the line's
   * date is in another month than its tab, and it is right; `why` then has either of the others too, and `isTotalRight` says
   * all of it.
   */
  needs: { field: "total" | "money-in" | "month" | "reason" | "words"; why: string } | null;
}

/**
 * GET /api/scans/:id/offer?year=&key=: what filing the receipt on that bank line would do, or why it can't be filed there,
 * in one sentence. For a line that was searched for; a possible line has the same as its `file`. 404 as for the receipt,
 * 400 for an address that names no line.
 */
export type LineOffer = { offer: FilingOffer; why: null } | { offer: null; why: string };

/** A bank line that something on the receipt speaks for. */
export interface PossibleReceiptLine extends ReceiptLine {
  /** Which of the line's own values stand on the receipt. */
  on: LineMatch[];
  /** The same in words: "The amount, the date and the vendor are on the receipt." */
  foundBy: string;
  /** The receipt's own total, "€12.00", where the bank took another amount; null where they are the same. */
  receiptSays: string | null;
  /** Only this one may be shown as the suggestion. At most the first is. */
  suggested: boolean;
  /** Null when the receipt can't be filed on this line from here. */
  file: FilingOffer | null;
  /** Why it can't, in a sentence; not there when it can. */
  whyNot?: string;
}

/**
 * GET /api/scans/:id, where the ID is a Drive file's. 404 for a file that isn't a PDF in the program's folders. As old as
 * GET /api/scans may be: filing checks everything again before it writes.
 */
export interface ScanDetail {
  /** The receipt's file, its first one's when another was asked for. */
  id: string;
  /**
   * How many pages there are to show, over all its files: each is a picture at /api/scans/<id>/pages/<n>, from 1. 0 when
   * none can be shown.
   */
  pages: number;
  /** Its files in order. Each one's PDF downloads from /api/scans/<file ID>/pdf. */
  files: string[];
  /** `other`: not a receipt that is placed here, such as an Amazon invoice that no bank line has. */
  state: "open" | "filed" | "set-aside" | "other";
  /** The Drive folder it is in, by name. */
  where: string;
  /** One line saying what it is, or why it is set aside; null when there is nothing to say but `reason`. */
  what: string | null;
  /** Null for a file that has none, such as an Amazon invoice or a record: only the pages and `what` are shown. */
  fields: ReceiptFields | null;
  /** "Typed by you"; null when nothing was read. */
  readBy: string | null;
  /** Why it needs a look; null when nothing stands out. */
  reason: string | null;
  /** The Mac is still reading it, as `reason` says: asked for again in a moment, it may have more. */
  stillReading?: true;
  /** The field to look at first, and what to compare it with. */
  check: { field: ReceiptField; hint: string | null } | null;
  /** Nobody filed it, and it reads as paid in cash, so it goes on the Cash tab. */
  paidInCash?: true;
  /** Nobody filed it, and the app has the click that files it on the Cash tab (cash-receipt.ts). */
  canGoOnCash?: true;
  /** The bank line that has it; null when none has. */
  on: ReceiptLine | null;
  /** It is on the Cash tab. */
  onCash?: true;
  /**
   * Set beside `onCash` when its file is still in the inbox: a click stopped half way, or somebody linked it by hand. The
   * list keeps it, and no click finishes it: the undo of what is there does, and then it can be filed again.
   */
  halfOnCash?: true;
  /**
   * Set when it is on `on` and the rest of filing it isn't done, such as moving its file: a click stopped half way, or
   * somebody linked it in the sheet by hand. `state` is "filed" then. POST /api/scans/<id>/file with the `year` and `key` of `on`, this mark, and `isTotalRight` if `needs` asks, finishes it.
   */
  finish: FilingOffer | null;
  /**
   * Set when it can be set aside, with the `mark` that click sends. `rest`: it is set aside for this reason already, and the
   * rest isn't done, since a click stopped half way: the same click finishes it, and a copy then needs no `copyOf`.
   */
  aside: { mark: string; rest: AsideReason | null } | null;
  /** Where it may belong; null for one that isn't open, or that has a page missing. */
  bank: {
    /** "This looks like Example Bakery, 05.10.2026, €13.40." Null when `reason` says it all. */
    says: string | null;
    /** The best line first, and up to three others. */
    lines: PossibleReceiptLine[];
  } | null;
}

/**
 * GET /api/scans/:id/pages/:n is a PNG. 404 when there is no such receipt or page, 422 when this Mac can't draw it: a
 * ScanUnread with why.
 */

/**
 * GET /api/scans/:id/bank-lines?q=: the bank lines that hold every word of `q`, those with no receipt first. With `taken=1`,
 * only those that have a receipt's file, for a copy.
 */
export interface FoundBankLines {
  lines: ReceiptLine[];
  /** "The first 30 of 212 bank lines. Type more to find yours.", or "No bank line fits."; null when all are here. */
  says: string | null;
}

/** On any of these addresses, and on a receipt's item: why there is no answer. A 502 names its problem, as Refused does. */
export interface ScanUnread {
  error: string;
  problemId?: string;
}

/** What POST /api/scans/:id/file takes. */
export interface FileReceiptBody {
  line: ReceiptLineName;
  /** The offer's own. */
  mark: string;
  /** Why the amounts differ, when they do. */
  reason?: { kind: "tip" } | { kind: "other"; text: string };
  /** The admin's own words for Details, beside the reason. */
  words?: string;
  /** The admin looked at the receipt, and what `needs` asks of it is so. */
  isTotalRight?: true;
  /** Others of the admin's were in line before it, so the answer may be that it isn't its turn yet (`notYetMs`). */
  behind?: true;
}

/** Beside any answer of a click that files. */
export interface StoppedRunTold {
  /**
   * That an earlier run stopped part-way, in a sentence, when this click took over the lock it had left. No run says it
   * again.
   */
  stoppedRun?: string;
}

export interface ReceiptFiled extends StoppedRunTold {
  /** The Change to undo, for /api/undo/changes/:id. Null when the receipt was on the line already, and all was done. */
  change: string | null;
  /**
   * The receipt was on the line already, and the click did the rest: `change` is that half alone, so its undo leaves the
   * receipt on the line.
   */
  onlyTheRest?: true;
}

/**
 * Not filed, or not all of it.
 * - 409 with `offer`: the receipt, its item or the line changed since. Nothing was written, and `offer` is how it is now.
 * - 409 with `runGoing`: a run is going.
 * - 422: it can't be filed there, or something the admin has to give is missing, which `offer` names.
 * - 502 with `left`: it stopped half way. The same click again finishes it.
 * - 502 without: Google couldn't be reached, and nothing was written.
 * - 404: the receipt isn't in the program's folders.
 * - 400: the request isn't a filing.
 */
export interface ReceiptNotFiled extends StoppedRunTold {
  error: string;
  /** Null when it can't be filed on that line any more. */
  offer?: FilingOffer | null;
  runGoing?: true;
  /** With a 422: Settings or the run lock are in the way, so any other receipt would be refused too. */
  refusesAll?: true;
  /** One with `behind` whose turn it isn't yet: nothing was begun, and it may be sent again after so many milliseconds. */
  notYetMs?: number;
  /** What is done and what isn't, each a sentence. */
  done?: string[];
  left?: string[];
  /**
   * With a 502, and a 422 when the lock or Settings couldn't be read: the problem that was kept, as Refused has it. A click
   * that a change made meanwhile stopped half way has none.
   */
  problemId?: string;
  /** With `left`: the Change that holds what is done, or null when nothing of it is logged. */
  change?: string | null;
}

/** Why a receipt belongs on no bank line. `not-ours`: the program didn't pay it. */
export type AsideReason = "not-a-receipt" | "not-ours" | "copy";

/**
 * What POST /api/scans/:id/set-aside takes. It answers as filing does: a ReceiptFiled, or a ReceiptNotFiled with no `offer`.
 * A 409 without `runGoing` or `notYetMs` means that the receipt, its item or the receipt it copies changed since.
 */
export interface SetAsideBody {
  reason: AsideReason;
  /** The one in the receipt's `aside`. */
  mark: string;
  /** What a copy is a copy of: the receipt on a bank line, or one that waits. */
  copyOf?: ReceiptLineName | { scan: string };
  /** As a filing's. */
  behind?: true;
}
