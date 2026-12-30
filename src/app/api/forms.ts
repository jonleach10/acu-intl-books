// The Missing Receipt Form of a bank line: its card before anything is typed, its PDF, and filing it. Re-exported by
// src/app/api.ts. Every text is ready to show, but a line's `key`, `paidBy`, `mark`, `field` and `change`.

/** What names a bank line: the year of its finance sheet, and its `key` as `BankLineWords` has it. */
export interface FormLineName {
  year: number;
  key: string;
}

export type FormPaidBy = "card" | "cash" | "transfer";

/** What the admin types or picks. */
export type FormField = "items" | "purpose" | "attendees" | "paidBy" | "isPayment";

/** What POST /api/forms/prepare takes. 400 when it isn't this. */
export interface PrepareFormsBody {
  lines: FormLineName[];
}

/** One for each line, in the order asked. 422 while Settings need fixing, and 502 when Google couldn't be read. */
export interface PreparedForms {
  forms: PreparedForm[];
}

/** `why`: one sentence on why the line can have no form. The others have their cards all the same. */
export type PreparedForm =
  { line: FormLineName; card: FormCard; why: null } | { line: FormLineName; card: null; why: string };

export interface FormCard {
  /** "Files to: Example Bakery, 20.10.2026, €14.00, October". */
  filesTo: string;
  /** What the form says whatever is typed. */
  fixed: {
    /** The vendor, with the bank's own words after it when there are any. */
    purchasedFrom: string;
    /** The day of the purchase, or the bank's day when it doesn't say. */
    date: string;
    amount: string;
    signer: string;
    signedOn: string;
  };
  /**
   * What to ask where nothing says whether the line is a payment out, in words: the admin has to look, and send `isPayment`.
   * Null where the import record or the bank says it.
   */
  asksPayment: string | null;
  /** How the bank says it was paid. Null: the admin has to pick. */
  paidBy: FormPaidBy | null;
  /** What Attendees start with; "" for nothing. */
  attendees: string;
  /** Sentences to read before the form is made. */
  says: string[];
  /**
   * Stands for the line, the bank's word on it, the settings, the blank form, the signature and the day. Filing sends it back
   * as it is.
   */
  mark: string;
}

/** What POST /api/forms/preview takes. */
export interface FormBody {
  line: FormLineName;
  items: string;
  purpose: string;
  /** Left out: the card's own. "" for none. */
  attendees?: string;
  /** Used only where the card has none. */
  paidBy?: FormPaidBy;
  /** The admin looked, and something was paid for. Needed where the card asks it. */
  isPayment?: true;
}

/**
 * POST /api/forms/preview gives the signed form as a PDF, and files nothing. Otherwise a FormRefused:
 * - 422: there can be no such form, and `field` is what to change when that was typed; or Settings need fixing.
 * - 502: Google couldn't be reached.
 * - 400: the request isn't one.
 */
export interface FormRefused {
  error: string;
  field?: FormField;
  /** When it failed: the problem that was kept, as Refused has it. */
  problemId?: string;
}

/** What filing a form takes. */
export interface FileFormBody extends FormBody {
  /** The card's own. */
  mark: string;
}

/** What an answer to a click has, filed or not. */
interface FormAnswered {
  /**
   * That an earlier run stopped part-way, in a sentence, when this click took over the lock it had left. No run says it
   * again.
   */
  stoppedRun?: string;
}

export interface FormFiled extends FormAnswered {
  /** "Filed the Missing Receipt Form on the payment. Made by Example Program." */
  says: string;
  /** The Change to undo, for /api/undo/changes/:id. */
  change: string;
  /** Sentences on what the form left out, such as bank details that were typed. */
  warnings: string[];
  /** The form is filed and something that goes with it isn't, in words. */
  missed?: string;
  /** With `missed`, when something failed: the problem that was kept. */
  problemId?: string;
}

/**
 * Not filed, or not all of it.
 * - 409: something changed since the card was made, so nothing was written; with `runGoing`, a run is going.
 * - 422: as for a preview.
 * - 502 with `left`: it stopped half way.
 * - 502 without: Google couldn't be reached, and nothing was written.
 * - 400: the request isn't one.
 */
export interface FormNotFiled extends FormRefused, FormAnswered {
  runGoing?: true;
  /** What is done and what isn't, each a sentence. */
  done?: string[];
  left?: string[];
  /** With `left`: the Change that holds what is done, to undo. Null when none is known. */
  change?: string | null;
}
