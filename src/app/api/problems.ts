// The stuck panel, Report a Problem, and the problem report's preview and sending. Re-exported by src/app/api.ts.

/**
 * What a route answers when it refuses or fails. `problemId` is there when the app kept what went wrong as a problem:
 * GET /api/problems/:id gives its stuck view. Start, the months screen's and the Runs screen's reads, an Amazon window
 * that didn't open and a run that is gone send it, and so do a click that failed and a page's failed read, in types of their
 * own. `error` is always the app's own sentence, never an error's text.
 */
export interface Refused {
  error: string;
  problemId?: string;
}

/**
 * GET /api/problems/:id: what is stuck, in plain words. The screen shows the three blocks as they are:
 * what is stuck, that what was done is kept, and what still works.
 */
export interface StuckView {
  problemId: string;
  /**
   * The problem to report for this one: a run's or a start's when the app's own read only met the same again just after
   * it, else its own ID.
   */
  sameAs: string;
  /** What stopped, such as "Mark rows that need no receipt stopped". */
  title: string;
  /** What is stuck: one sentence, the problem's own. */
  stuck: string;
  /** What was done is kept, with the run's counts in words, or that nothing was changed. */
  kept: string;
  /** What still works: whole sentences. None for an import, whose own message says what to do. */
  works: string[];
  /**
   * Whether starting again may help: a run that stopped on Google, the lock, a restart or a failed step, or an Amazon
   * window that didn't open.
   */
  canStartAgain: boolean;
}

/** GET /api/support: who the admin calls, and the problem a report would be about. */
export interface SupportView {
  /** Support's name and email as the last read that reached Settings found them; each null when they gave none. */
  name: string | null;
  email: string | null;
  /** This launch's latest problem, or null when there's none: a report is then the admin's own. */
  problemId: string | null;
  /** The names of the reports saved only on this Mac, newest first, each as ReportPreview's `reportName`. */
  unsent: string[];
  /** There when Send Again can save those in Google Drive. */
  sendAgain?: true;
  /**
   * Those of them that Send Again can't save there, as its answer would say: they aren't known to be from the tool
   * spreadsheet this Mac uses now. Absent when there are none.
   */
  emailOnly?: Pick<ReportSent, "reportName" | "draft" | "message">[];
}

/** POST /api/problems/report/preview's body. `problemId` null: the admin's own report from Report a Problem. */
export interface ReportPreviewBody {
  problemId: string | null;
  /** In your words: optional, at most 2000 characters are kept. */
  words?: string;
}

/**
 * POST /api/problems/report/preview: the report exactly as it would be saved. It writes nothing. A 422 says the words
 * hold what a report can't (bank details, an email, a link or an ID), or that there is neither a problem nor words to
 * report, a 404 that the problem is no longer known, and a
 * 500 that the report couldn't be made safe to send.
 */
export interface ReportPreview {
  /** What Send to Support sends back, so what is saved is what the admin saw. Kept 30 minutes, the last 5. */
  previewId: string;
  /** "Problem report <report ID>". */
  reportName: string;
  text: string;
  /** Whether the words lost anything but spacing: a value replaced with "…", bank details taken out, or cut. */
  wordsChanged: boolean;
  /**
   * The words may still hold a name the app couldn't look for: Google hasn't given the one on the admin's account since the
   * app was opened, or this tool spreadsheet's Settings haven't given the program's, the signer's and support's.
   */
  nameUnchecked: boolean;
}

/** POST /api/problems/report/send's body: Send to Support, for the report a preview showed. */
export interface ReportSendBody {
  previewId: string;
}

/** POST /api/problems/report/send-again's body: Send Again, for one of SupportView's `unsent`. */
export interface ReportSendAgainBody {
  reportName: string;
}

/**
 * POST /api/problems/report/send: the previewed report is saved, and the admin gets a draft to send. The app sends no
 * email. A 404 says the preview isn't kept any more, a 422 that the report has to be looked at again, and a 500 that it
 * couldn't be saved; pressing Send again after a 500 is safe.
 *
 * POST /api/problems/report/send-again answers the same for a report on this Mac. A 404 says it isn't there any more.
 */
export interface ReportSent {
  /** `drive`: in Google Drive, where support can open it. `mac-only`: on this Mac alone, and `message` can say why. */
  saved: "drive" | "mac-only";
  /**
   * There when it is on this Mac alone and the app can save reports in Google Drive: whether Send Again may help. False for
   * a report that can't go there, however often it is sent.
   */
  sendAgain?: boolean;
  /** The preview's `reportName`. */
  reportName: string;
  /** A mailto: link to support's address, or null when Settings give none the app can use. */
  draft: string | null;
  /** Where the report is and what the admin does next, in whole sentences. */
  message: string;
}
