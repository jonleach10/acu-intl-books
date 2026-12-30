// A receipt with no row: Part of Another Receipt joins two scans of one payment. Pure. The
// candidates are the other scans waiting in the inbox, nearest in date first. The plan sets the page order the
// admin chose, keeps a group's own parts in their order, gives the first page this scan's reading, and
// gives every other page without a full reading the same one, because `file` names each page from its own
// reading and holds a group with an unread part. The new manifest goes through `validateManifest`, so the
// parts rules are called, never copied. A filed scan is refused.

import { type CalendarDate, daysBetween } from "../dates";
import {
  type Manifest,
  type ManifestEntry,
  type RawReading,
  readingOf,
  validateManifest,
} from "../../tools/receipts-inbox/manifest";

export type PageOrder = "this-first" | "other-first";

export interface JoinCandidate {
  entry: ManifestEntry;
  /** Days between this scan's date and the candidate's (by reading, else by Drive date); null when either is unknown. */
  daysApart: number | null;
}

/** The other scans waiting in the inbox: not filed, not a part, not set aside. */
export function joinCandidates(
  manifest: Manifest,
  thisId: string,
  opts: { inInbox: ReadonlySet<string>; scanDate: (fileId: string) => CalendarDate | null },
): JoinCandidate[] {
  const parts = partNames(manifest);
  const self = manifest.entries.find((e) => e.fileId === thisId);
  const thisDate = self ? dateOf(self, opts.scanDate) : null;
  return manifest.entries
    .filter((e) => e.fileId !== thisId && opts.inInbox.has(e.fileId) && isWaiting(e) && !parts.has(e.driveName))
    .map((entry): JoinCandidate => {
      const date = dateOf(entry, opts.scanDate);
      return { entry, daysApart: thisDate && date ? Math.abs(daysBetween(thisDate, date)) : null };
    })
    .sort(
      (a, b) =>
        (a.daysApart ?? Number.MAX_SAFE_INTEGER) - (b.daysApart ?? Number.MAX_SAFE_INTEGER) ||
        (a.entry.driveName < b.entry.driveName ? -1 : a.entry.driveName > b.entry.driveName ? 1 : 0),
    );
}

export type JoinRefusal =
  "self" | "not-found" | "not-waiting" | "part" | "set-aside" | "filed" | "no-reading" | "invalid";

const REFUSALS: Record<JoinRefusal, string> = {
  self: "A scan can't be joined to itself.",
  "not-found": "That scan isn't in the list any more. Read it again.",
  "not-waiting": "This scan isn't waiting to be filed any more.",
  part: "That scan is already part of another receipt.",
  "set-aside": "That scan is set aside and is never filed.",
  filed: "That scan is filed. Adding a page to a filed receipt comes with a later update.",
  "no-reading": "This scan has no reading to give the joined receipt. Correct the reading first.",
  invalid: "Those scans can't be joined as they stand.",
};

export interface JoinPlan {
  /** The manifest after the join, validated. */
  manifest: Manifest;
  /** File IDs in page order; pages[0] is the main scan. */
  pages: string[];
  /** File IDs given the group's reading in the cache, in page order. */
  readingAdded: string[];
}

export type JoinResult = { ok: true; plan: JoinPlan } | { ok: false; why: JoinRefusal; words: string; detail?: string };

export function planJoin(manifest: Manifest, thisId: string, otherId: string, order: PageOrder): JoinResult {
  const refuse = (why: JoinRefusal, detail?: string): JoinResult => ({
    ok: false,
    why,
    words: REFUSALS[why],
    ...(detail !== undefined ? { detail } : {}),
  });
  if (thisId === otherId) return refuse("self");
  const self = manifest.entries.find((e) => e.fileId === thisId);
  const other = manifest.entries.find((e) => e.fileId === otherId);
  if (!self || !other) return refuse("not-found");

  const parts = partNames(manifest);
  if (!isWaiting(self) || parts.has(self.driveName)) return refuse("not-waiting");
  if (other.status === "filed" || other.filed) return refuse("filed");
  if (parts.has(other.driveName)) return refuse("part");
  if (!isWaiting(other)) return refuse("set-aside");
  const reading = rawReadingOf(self);
  if (reading === null) return refuse("no-reading");

  const thisGroup = groupOf(manifest, self);
  const otherGroup = groupOf(manifest, other);
  if (thisGroup === null || otherGroup === null) return refuse("invalid", "a part names no single scan");
  const pages = order === "this-first" ? [...thisGroup, ...otherGroup] : [...otherGroup, ...thisGroup];

  const readingAdded = pages.filter((p, i) => (i === 0 ? p !== self : rawReadingOf(p) === null)).map((p) => p.fileId);
  const entries = manifest.entries.map((e): ManifestEntry => {
    const at = pages.indexOf(e);
    if (at < 0) return e;
    const next: ManifestEntry = { ...e };
    delete next.parts;
    if (at === 0) next.parts = pages.slice(1).map((p) => p.driveName);
    if (readingAdded.includes(e.fileId)) next.read = { ...reading };
    return next;
  });

  try {
    return {
      ok: true,
      plan: { manifest: validateManifest({ entries }), pages: pages.map((p) => p.fileId), readingAdded },
    };
  } catch (err) {
    return refuse("invalid", err instanceof Error ? err.message : String(err));
  }
}

/** Waiting to be filed: new, and none of the decisions that set a scan aside. */
function isWaiting(e: ManifestEntry): boolean {
  return (
    e.status === "new" &&
    e.filed === undefined &&
    e.duplicateOf === undefined &&
    e.discarded === undefined &&
    e.onSheet === undefined &&
    e.personalCard === undefined
  );
}

/** The Drive names some scan lists as its parts. */
function partNames(manifest: Manifest): Set<string> {
  return new Set(manifest.entries.flatMap((e) => e.parts ?? []));
}

/** The scan and its parts, in page order; null when a part names no single scan. */
function groupOf(manifest: Manifest, main: ManifestEntry): ManifestEntry[] | null {
  const group = [main];
  for (const name of main.parts ?? []) {
    const found = manifest.entries.filter((e) => e.driveName === name);
    if (found.length !== 1) return null;
    group.push(found[0]!);
  }
  return group;
}

function rawReadingOf(e: ManifestEntry): RawReading | null {
  return e.read === null || "unreadable" in e.read ? null : e.read;
}

function dateOf(e: ManifestEntry, scanDate: (fileId: string) => CalendarDate | null): CalendarDate | null {
  return readingOf(e)?.date ?? scanDate(e.fileId);
}
