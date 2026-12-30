// What the launcher's update check found, for Settings and a problem report. It imports nothing, so lifetime.ts can
// take it without what a report is built from.

/** The steps an update can stop at, as launcher/runtime.sh names them, in support's words. */
export const UPDATE_STEPS = {
  release: "its release.json isn't valid",
  download: "the download failed",
  checksum: "the checksum doesn't match",
  unpack: "the archive couldn't be unpacked",
  node: "Node couldn't be fetched",
  chromium: "Chromium couldn't be fetched",
  switch: "it couldn't be made the current release",
} as const;
export type UpdateStep = keyof typeof UPDATE_STEPS;

/**
 * What the launcher's update check found at this launch (run/update.json, lifetime.ts reads it). Times are UTC, ISO
 * 8601. A file that an older launcher wrote has neither `at` nor `failed`.
 */
export type UpdateCheck = { at?: string } & (
  { from: string; to: string } | { none: true } | { unreachable: true; failed?: UpdateFailure }
);
export type UpdateFailure =
  /** No release's answer. `curl` is its exit code, 0 when something else answered. `since`: the first failure in a row. */
  { what: "check"; curl: number; since: string } | { what: "install"; to: string; step: UpdateStep };
