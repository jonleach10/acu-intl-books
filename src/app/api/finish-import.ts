// What finishing a bank import that stopped half-way would do. Re-exported by src/app/api.ts. Every string is ready to show.

/** An import that stopped. */
export interface StoppedImportView {
  /** The bank file's name, with any account number masked. */
  file: string;
  /** The day it ran, in the program's Date format. */
  date: string;
  /** Its months, oldest first. */
  months: {
    /** "October 2026". */
    name: string;
    /** The rows it was to add there. */
    rows: number;
    /** Whether none of them is in the sheet, so that the file has to be imported again. */
    importAgain: boolean;
    /** What finishing does there, in a sentence. */
    effect: string;
    /**
     * The rows that importing the file again adds there, oldest first, for the admin to look for in the sheet before they
     * do: each date and amount in the program's formats, the amount as the sheet shows it. Empty unless `importAgain`.
     */
    toImport: { date: string; amount: string }[];
  }[];
}

/**
 * GET /api/import/unfinished: the preview of Finish the Last Import. It writes nothing. Settings that need fixing are a
 * 422, and a sheet, a log or a file that can't be read a 502, each a Refused.
 */
export type FinishPreview =
  | {
      state: "ready";
      /** Usually one, the oldest first. */
      imports: StoppedImportView[];
      /** Changes when what finishing does changes. */
      digest: string;
    }
  /** Every import finished. */
  | { state: "nothing"; message: string }
  /** The app can't finish it by itself. */
  | { state: "refused"; message: string }
  /** A run is going that may be that import: the admin waits for it. */
  | { state: "going"; message: string };

/**
 * POST /api/import/finish, with the digest of the preview it confirms as `digest`: a 202 with the run's ID. A 409 with a
 * `preview` is what there is to finish now. A 409 without one names the run that is going. The rest are a Refused.
 */
export interface FinishRefused {
  error: string;
  preview?: FinishPreview;
}
