// What importing a bank export would do, for the Bank Import screen. Re-exported by src/app/api.ts. Every string is ready
// to show, with any bank reference the shared scrub knows left out.

/** Why a file can't be imported, or nothing can be yet. `message` words each; the kind is for the screen to tell them apart. */
export type ImportRefusalKind =
  /** Over 5 MB. */
  | "too-big"
  /** Not the program's bank export, or saved by another app since. */
  | "unknown-format"
  | "unreadable-rows"
  | "no-rows"
  /** The export of another account than the import record's. */
  | "other-account"
  /** Bookings from a year with no finance sheet or no months in it, or new ones from a finished year. */
  | "year-not-in-sheet"
  /** Several rows look like imported ones whose text the bank has changed. */
  | "in-other-words"
  /** Drive has no year folder, or no test folder in it, so the file can't be kept. */
  | "folder-not-in-drive"
  /** A finance sheet has no Template tab, no Category dropdown, a Category missing from it, or columns out of place. */
  | "sheet-not-ready"
  /** There is no import record, or it can't be gone by. */
  | "record-not-ready"
  /** An earlier import may have stopped half-way. */
  | "earlier-import-unfinished"
  /** The same, but a run is going, which may be that import. */
  | "run-going"
  /** The vendor rules aren't set up, or need fixing. */
  | "rules-not-ready";

/** A row the import would add. */
export interface ImportPreviewRow {
  /** The booking date, in the program's Date format. */
  date: string;
  /** "October 2026". */
  month: string;
  vendor: string;
  /** "" when no rule gives one. */
  category: string;
  /** In the program's Money format, with a "+" before a payment in. */
  amount: string;
  /** Whether a vendor rule matched. When none did, `vendor` is the bank's own text. */
  ruleMatched: boolean;
  /** Whether the import then marks it as needing no receipt. */
  needsNoReceipt: boolean;
}

/**
 * POST /api/import/preview, with the file as `file` in a multipart form. It writes nothing and keeps nothing. A request
 * with no file is a 400, Settings that need fixing a 422, and a sheet that can't be read a 502, each a Refused.
 */
export type ImportPreview =
  | {
      state: "ready";
      /** The file's name, with any account number masked. */
      file: string;
      /** The last four characters of the account. */
      accountLastFour: string;
      /** The first and last booking dates in the file; null while every row in it is pending. */
      bookings: { first: string; last: string } | null;
      /** The file's rows. They add up to all of them. */
      counts: { new: number; alreadyIn: number; pending: number; beforeStart: number };
      /** The months the new rows go in, oldest first. */
      months: { name: string; rows: number; isNew: boolean }[];
      /** The same months in a sentence: "October and November", with their years when they differ. "" for none. */
      monthsInWords: string;
      /** The new rows, oldest first. */
      rows: ImportPreviewRow[];
      /** Why there is no row to add, in a sentence; null when there is one. */
      nothing: string | null;
      /** What to look at before importing, a sentence or two each: possible duplicates and how to leave them out, and rows left out. */
      notes: string[];
      /**
       * Whether the file is in Bank statements already, for a file with nothing new: while it isn't, importing it only
       * keeps it. Not there for a file with new rows, which is kept with them, or with no booked row, which can't be.
       */
      kept?: boolean;
      /**
       * What the file says of its new cash withdrawals, once the import adds them to the Cash tab too: how many it can add,
       * the card fee of each that has one, and as "20.10.2026, €55.50" those whose card fee the file doesn't say, and those
       * that the notes name as possible duplicates.
       */
      cashLines?: { withdrawals: string[]; fees: string[]; unknown: string[]; duplicates: string[] };
      /** Changes when the file, the rows to add, the notes or the import record does. */
      digest: string;
    }
  | { state: "refused"; kind: ImportRefusalKind; message: string };

/**
 * POST /api/import, with the file as `file` and the digest of the preview it confirms as `digest`, in a multipart form: a
 * 202 with the run's ID. A 409 with a `preview` is the file as it is now: something changed since, it can't be imported, or
 * nothing in it is new and it is kept already. A 409 without one names the run that is going. The rest are a Refused.
 */
export interface ImportRefused {
  error: string;
  preview?: ImportPreview;
}
