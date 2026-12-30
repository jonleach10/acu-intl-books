// The scans of one load of DriveScanStore, and what the caller changed in them, as a scan's move or upload carries it onto
// the scan's own file.
//
// - It is compared with this load, and is only what the caller changed: whatever else a file stores, such as a value the
//   manifest has no place for or a link it couldn't show, stays as it is.
// - Two Macs may decide at once, and Drive can't refuse a write to a file that changed. So a file is read again when it is
//   asked for, and one that isn't as this load left it is refused, never merged. What's left is the time between that look
//   and the move.
// - A file may be in more than one state this load left it in: as it was loaded, or as a move it was asked for left it. The
//   look says which, and what is carried is worked out against that one.
// - Nothing here logs a line, and no message has a name, an amount or a receipt's text in it.

import { isDeepStrictEqual } from "node:util";
import type { CalendarDate } from "../../shared/dates";
import type { DriveFile } from "../../shared/google/drive";
import { unlessGone } from "../../shared/google-errors";
import type { RowSubject } from "../../shared/items/key";
import { PlainError } from "../../shared/plain-error";
import { type Manifest, type ManifestEntry, validateManifest } from "./manifest";
import type { BesideManifest, DecidedRow, KeptScan, LoadedScans, LoadedTab, ReadBy, ScanNote, ScanPlan } from "./scans";
import {
  changesTo,
  contentMark,
  NOTHING_STORED,
  type ReadingBy,
  type StoredDecisions,
  type StoredScan,
} from "./stored-scan";

type Properties = Readonly<Record<string, string>>;

/** A file as the load found it. */
export interface LoadedFile {
  md5: string | undefined;
  /** The ID of the folder it is in. */
  folder: string | undefined;
  /** The day it reached Drive. */
  arrived: CalendarDate | null;
  properties: Properties;
  stored: StoredScan;
}

export interface DriveScansPorts {
  getFile(fileId: string): Promise<DriveFile>;
  /** The folder's ID, or those of a month that has two; none when there is none. */
  foldersAt(path: readonly string[]): Promise<readonly (string | undefined)[]>;
}

/** A file changed since the load, so what its move would carry isn't given. */
export class ScansChangedError extends PlainError {
  override name = "ScansChangedError";
  constructor() {
    super(
      "Something changed since the receipts were loaded, so not everything was saved. Load them again, then try again.",
    );
  }
}

const NOT_THIS_LOAD =
  "These receipts aren't the ones that were loaded, so nothing was saved. Load them again, then try again.";
const DONT_FIT =
  "What was decided about these receipts doesn't fit together, so nothing was saved. Load them again, then try again.";
const NO_LINE =
  "A receipt can't be put with that bank line: its date or its amount can't be read, or it wasn't there when the receipts were loaded.";
const FORM = "missing-receipt-form";

/** What an entry says that a file stores, with every other scan named by its file ID. */
interface Facts {
  read: ManifestEntry["read"];
  target: ManifestEntry["target"];
  mdr: boolean;
  email: ManifestEntry["source"];
  /** Why it's left out: one decision, however many values it has. */
  aside: Pick<ManifestEntry, "discarded" | "onSheet" | "personalCard" | "duplicateOf">;
  beside: BesideManifest;
}

const NO_FACTS: Facts = { read: null, target: undefined, mdr: false, email: undefined, aside: {}, beside: {} };

/** One state a file may be in, and what the entry said when it was. */
interface State {
  properties: Properties;
  stored: StoredScan;
  facts: Facts;
  /** By its path when a move is to bring it there: the folder may not be made yet. */
  folder: { id: string | undefined } | { path: readonly string[] };
}

/** A file this load knows. */
interface Known {
  fileId: string;
  md5: string | undefined;
  /** As it was last seen; null for an upload that wasn't seen yet. */
  now: State | null;
  /** What each move or upload it was asked for since leaves. */
  handed: State[];
}

/** Which load gave out an entry. */
const givenOut = new WeakMap<ManifestEntry, LoadedScans>();

export class DriveScans implements LoadedScans {
  manifest: Manifest;
  readonly notes: ScanNote[];
  readonly beside: Map<string, BesideManifest>;
  readonly readBy: ReadBy;
  readonly named: ReadonlyMap<string, RowSubject>;
  readonly arrived: ReadonlyMap<string, CalendarDate>;
  readonly settled: ReadonlySet<string>;
  readonly files: LoadedScans["files"];
  readonly cameIn: ReadonlyMap<string, number>;
  readonly copyOf = new Map<string, KeptScan>();
  readonly tabs: readonly LoadedTab[];
  readonly #known = new Map<string, Known>();
  readonly #subjects: ReadonlyMap<string, RowSubject>;
  readonly #ports: DriveScansPorts;

  /** `subjects`: the bank line in each row of the sheet, by `rowKey`. */
  constructor(
    { manifest, notes, settled, files: listed, cameIn }: ScanPlan & Pick<LoadedScans, "settled" | "files" | "cameIn">,
    files: ReadonlyMap<string, LoadedFile>,
    { tabs, subjects }: { tabs: readonly LoadedTab[]; subjects: ReadonlyMap<string, RowSubject> },
    ports: DriveScansPorts,
  ) {
    this.tabs = tabs;
    this.manifest = manifest;
    this.notes = notes;
    this.settled = settled;
    this.files = listed;
    this.cameIn = cameIn;
    this.#subjects = subjects;
    this.#ports = ports;
    this.beside = new Map(
      [...files].flatMap(([fileId, { stored }]) => {
        const beside = besideIn(stored.decisions);
        return Object.keys(beside).length === 0 ? [] : [[fileId, beside] as const];
      }),
    );
    // The caller changes the manifest it gets, so it's compared with a copy.
    const facts = factsIn(structuredClone(manifest.entries), this.beside);
    for (const [fileId, { md5, folder, properties, stored }] of files) {
      const now = { properties, stored, facts: facts.get(fileId) ?? NO_FACTS, folder: { id: folder } };
      this.#known.set(fileId, { fileId, md5, now, handed: [] });
    }
    for (const entry of manifest.entries) givenOut.set(entry, this);
    this.named = new Map(
      [...files].flatMap(([fileId, { stored }]) =>
        stored.decisions.target ? [[fileId, stored.decisions.target] as const] : [],
      ),
    );
    this.arrived = new Map(
      [...files].flatMap(([fileId, { arrived }]) => (arrived === null ? [] : [[fileId, arrived] as const])),
    );
    this.readBy = new Map(
      manifest.entries.flatMap(({ fileId, read }) => {
        const by = files.get(fileId)?.stored.reading?.by;
        // A later version's word for who made it goes on as it is.
        return read === null || by === undefined ? [] : [[fileId, by as ReadingBy] as const];
      }),
    );
  }

  async propertiesOf(fileId: string, to: readonly string[], by: ReadBy = new Map()): Promise<Record<string, string>> {
    const entries = this.#entries();
    const entry = entries.find((e) => e.fileId === fileId);
    if (entry === undefined) throw new PlainError(NOT_THIS_LOAD);
    const facts = factsIn(entries, this.beside).get(fileId)!;
    const kept = this.copyOf.get(fileId);
    if (kept !== undefined) facts.aside = { duplicateOf: kept.fileId };
    const fresh: Known = { fileId, md5: entry.md5, now: null, handed: [] };
    const known = this.#known.get(fileId) ?? fresh;

    const found = await this.#look(known);
    // A file that is about to be uploaded isn't there yet.
    const state = found ?? (known.now === null && (await this.#isGone(fileId)) ? newFile() : null);
    if (state === null) throw new ScansChangedError();
    const stored = this.#storedWith(state, facts, known.md5, by.get(fileId));
    const changes = changesTo(stored, state.properties);
    if (await this.#isKeptLost(state.facts, facts, kept?.in ?? this)) throw new ScansChangedError();
    known.handed.push({ properties: { ...state.properties, ...changes }, stored, facts, folder: { path: to } });
    this.#known.set(fileId, known);
    // An upload's entry is the caller's own, and this load's from here on.
    if (known === fresh)
      givenOut.set(
        this.manifest.entries.find((e) => e.fileId === fileId)!,
        this,
      );
    return changes;
  }

  /**
   * A copy of the manifest's entries: this load's own, or of a file it doesn't know. One made from another load's would say
   * that what was decided since was taken back.
   */
  #entries(): ManifestEntry[] {
    const { entries } = this.manifest;
    if (entries.some((e) => givenOut.get(e) !== this && (givenOut.has(e) || this.#known.has(e.fileId))))
      throw new PlainError(NOT_THIS_LOAD);
    try {
      return validateManifest(structuredClone({ entries })).entries;
    } catch {
      // What it says has a scan's name in it, which may be its vendor and its amount.
      throw new PlainError(DONT_FIT);
    }
  }

  /** What the file is to store: what it stored, with what the caller changed. */
  #storedWith({ stored, facts: was }: State, now: Facts, md5: string | undefined, by: string | undefined): StoredScan {
    // With the mark that it is a scan, which a month folder can't tell.
    const next: StoredScan = { ...stored, is: stored.is ?? "scan", decisions: { ...stored.decisions } };
    const { decisions } = next;
    if (
      !isDeepStrictEqual(was.read, now.read) ||
      (now.read !== null && by !== undefined && by !== stored.reading?.by)
    ) {
      if (now.read !== null && by === undefined) throw new Error("A new reading is saved with who made it");
      next.reading = now.read === null ? null : { read: now.read, by: by!, content: contentMark(md5!) };
    }
    if (!isDeepStrictEqual(was.email, now.email)) next.email = now.email ?? null;
    if (was.mdr !== now.mdr) setOrDelete(decisions, "record", now.mdr ? FORM : undefined);
    if (!isDeepStrictEqual(was.target, now.target)) setOrDelete(decisions, "target", this.#subjectOf(now.target));
    if (!isDeepStrictEqual(was.aside, now.aside)) {
      setOrDelete(decisions, "discarded", now.aside.discarded);
      setOrDelete(decisions, "onSheet", this.#subjectOf(now.aside.onSheet));
      setOrDelete(decisions, "personalCard", now.aside.personalCard);
      setOrDelete(decisions, "duplicateOf", now.aside.duplicateOf);
    }
    if (!isDeepStrictEqual(was.beside, now.beside)) {
      setOrDelete(decisions, "difference", now.beside.difference);
      setOrDelete(decisions, "notLines", now.beside.notLines);
    }
    return next;
  }

  /** The bank line in a row of the sheet as it was loaded. */
  #subjectOf(row: { tab: string; row: number } | undefined): RowSubject | undefined {
    if (row === undefined) return undefined;
    const subject = this.#subjects.get(rowKey(row));
    if (subject === undefined) throw new PlainError(NO_LINE);
    return subject;
  }

  /**
   * The file as it is now, when that is a state this load left it in. Null when somebody else changed, moved, replaced or
   * removed it, to what this Mac wants too: a first page says how many pages it has, and not which.
   */
  async #look(known: Known): Promise<State | null> {
    const file = await unlessGone(() => this.#ports.getFile(known.fileId));
    // With other content it's another receipt, and what was decided was about the one before.
    if (file === null || file.trashed || file.md5Checksum !== known.md5) return null;
    const values = ownValues(file.properties ?? {});
    const folder = file.parents?.[0];
    const isIt = async (state: State): Promise<boolean> =>
      isDeepStrictEqual(values, ownValues(state.properties)) &&
      ("id" in state.folder ? [state.folder.id] : await this.#ports.foldersAt(state.folder.path)).includes(folder);
    for (const state of known.handed) {
      if (!(await isIt(state))) continue;
      known.handed = [];
      return (known.now = { ...state, folder: { id: folder } });
    }
    return known.now !== null && (await isIt(known.now)) ? known.now : null;
  }

  async #isGone(fileId: string): Promise<boolean> {
    return (await unlessGone(() => this.#ports.getFile(fileId))) === null;
  }

  /**
   * Whether the scan a new copy is to be kept instead of changed: the other Mac may have said that it's the copy, and then
   * both would be left out.
   */
  async #isKeptLost(was: Facts, { aside: { duplicateOf } }: Facts, load: KeptScan["in"]): Promise<boolean> {
    if (duplicateOf === undefined || duplicateOf === was.aside.duplicateOf) return false;
    return !(await load.isAsLoaded(duplicateOf));
  }

  async isAsLoaded(fileId: string): Promise<boolean> {
    const known = this.#known.get(fileId);
    if (known === undefined) throw new PlainError(NOT_THIS_LOAD);
    return (await this.#look(known)) !== null;
  }
}

/** The file of a receipt that is about to be uploaded. */
const newFile = (): State => ({ properties: {}, stored: NOTHING_STORED, facts: NO_FACTS, folder: { id: undefined } });

/** Of what a file stores, what the manifest has no place for. */
function besideIn({ difference, notLines }: StoredDecisions): BesideManifest {
  return {
    ...(difference === undefined ? {} : { difference }),
    ...(notLines === undefined ? {} : { notLines }),
  };
}

function factsIn(entries: readonly ManifestEntry[], beside: ReadonlyMap<string, BesideManifest>): Map<string, Facts> {
  const idOf = new Map(entries.map((e) => [e.driveName, e.fileId]));
  return new Map(
    entries.map((e) => {
      const { discarded, onSheet, personalCard, duplicateOf } = e;
      const facts: Facts = {
        read: withoutNote(e.read),
        target: e.target,
        mdr: e.mdr === true,
        email: e.source,
        aside: {
          ...(discarded === undefined ? {} : { discarded }),
          ...(onSheet === undefined ? {} : { onSheet }),
          ...(personalCard === undefined ? {} : { personalCard }),
          ...(duplicateOf === undefined ? {} : { duplicateOf: idOf.get(duplicateOf)! }),
        },
        // A copy: the caller may change the object it was given, and this is what a later state is compared with.
        beside: structuredClone(beside.get(e.fileId) ?? {}),
      };
      return [e.fileId, facts];
    }),
  );
}

/** A file stores no note: it may hold an address. */
function withoutNote(read: ManifestEntry["read"]): ManifestEntry["read"] {
  if (read === null || "unreadable" in read) return read;
  const rest = { ...read };
  delete rest.note;
  return rest;
}

/** A row of the sheet, as `subjects` has it. */
export const rowKey = ({ tab, row }: DecidedRow): string => JSON.stringify({ tab, row });

/** The app's own values on a file; other apps' may change. */
const ownValues = (properties: Properties): Record<string, string> =>
  Object.fromEntries(Object.entries(properties).filter(([key]) => /^(scan|reading)\./.test(key)));

function setOrDelete<T, K extends keyof T>(of: T, key: K, value: T[K] | undefined): void {
  if (value === undefined) delete of[key];
  else of[key] = value;
}
