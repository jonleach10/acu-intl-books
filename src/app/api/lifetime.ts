// The app's lifetime: which version is running, what the update at this launch fixed, and Quit.
// Re-exported by src/app/api.ts.

/** One release's notes from changes.json: what was fixed in it, in plain words. */
export interface ReleaseNotes {
  version: string;
  notes: string[];
}

/**
 * GET /api/about: the version running, and what the launcher's update check found at this launch (launch.sh's
 * run/update.json). `update` is null when nothing changed, after Dismiss, and under `npm run app`.
 */
export interface AboutView {
  version: string;
  update: {
    from: string;
    to: string;
    /** `back`: an older release was marked Latest, so the launcher went back to it. */
    direction: "up" | "back";
    /** Each release after `from` up to `to`, newest first. None going back. */
    notes: ReleaseNotes[];
  } | null;
  /** The update check couldn't reach GitHub, so this version started as it is. Cleared by Dismiss too. */
  unreachable: boolean;
  /** What failed in the update at this launch, for Settings: absent when nothing did, or when the launcher didn't say. */
  failed?: UpdateFailed;
}

export type UpdateFailed =
  /** `to` was found and couldn't be installed. */
  | { what: "install"; to: string }
  /** No check has worked `since` that date (DD.MM.YYYY), which was `days` whole days before this launch's check. */
  | { what: "check"; since: string; days: number };
