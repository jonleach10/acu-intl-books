// The run lock's record (ADR 0001): row 2 of the tool spreadsheet's `Run lock` tab says which run
// holds the lock. Pure: the columns, reading and writing the row, and `judge`, which says whether a run may
// take the lock. Taking, holding and releasing it are lock.ts's.

import { scrubBankIds } from "../bank-ids";
import { formatDateIn, type DateFormat } from "../program-format";
import { findHeader, type CellWrite } from "../sheet-cells";

/** The tool spreadsheet's tab that holds the record. */
export const RUN_LOCK_TAB = "Run lock";

/** Its header row. Columns are only ever added at the right, and found by name. */
export const RUN_LOCK_HEADERS = ["Run", "Person", "Via", "What", "Started", "Refreshed", "Step", "Process"] as const;

/** The note for people, two rows under the record. */
export const RUN_LOCK_NOTE = "The tools keep row 2. Don't edit it while a run is going.";

type Header = (typeof RUN_LOCK_HEADERS)[number];

const FIELD: Record<Header, keyof LockRecord> = {
  Run: "run",
  Person: "person",
  Via: "via",
  What: "what",
  Started: "started",
  Refreshed: "refreshed",
  Step: "step",
  Process: "process",
};

/** The record as the tab holds it: text, one field per column. */
export interface LockRecord {
  /** The run ID. Blank means free. */
  run: string;
  person: string;
  via: string;
  what: string;
  /** ISO 8601 with an offset. */
  started: string;
  /** ISO 8601 with an offset, moved on every minute and at each step. */
  refreshed: string;
  step: string;
  /** `<Mac name>#<its letters>:<process number>`. A version before the letters wrote `<Mac name>:<process number>`. */
  process: string;
}

/** The run asking, and the Mac it runs on (macHost). */
export interface Me {
  runId: string;
  host: string;
}

/** A Mac as one text: its name, for people, and `#` with its eight letters (mac-id.ts), which tell it from every other. */
export function macHost(name: string, letters: string): string {
  return `${name}#${letters}`;
}

/** The name and the letters in a macHost; no letters when it has none. */
export function macParts(host: string): { name: string; letters: string | null } {
  const match = /^(.*)#([a-z]{8})$/.exec(host);
  return match ? { name: match[1]!, letters: match[2]! } : { name: host, letters: null };
}

/**
 * Whether a record's run is on the Mac `host`. Only the letters say so: two Macs can share a name, and one Mac's name
 * can change. `unknown` when either has none, as in a record from a version before them.
 */
export function whichMac(process: string, host: string): "this" | "another" | "unknown" {
  const theirs = macParts(parseProcess(process)?.host ?? "").letters;
  const mine = macParts(host).letters;
  if (theirs === null || mine === null) return "unknown";
  return theirs === mine ? "this" : "another";
}

export type Verdict =
  | { kind: "free" }
  | { kind: "ours" }
  /** Another run held it but stopped refreshing it: it may be taken over. */
  | { kind: "stale"; record: LockRecord }
  /** Another run on this Mac held it, and its process is gone: it may be taken at once. */
  | { kind: "dead"; record: LockRecord }
  /** Another run holds it. `clockAhead`: its Refreshed is in the future, so its Mac's clock looks wrong. */
  | { kind: "held"; record: LockRecord; clockAhead: boolean };

/** Whether `me` may take the lock the record describes. `processAlive` says whether a process on this Mac is running. */
export function judge(record: LockRecord, now: Date, me: Me, processAlive: (pid: number) => boolean): Verdict {
  const run = record.run.trim();
  if (run === "") return { kind: "free" };
  if (run === me.runId) return { kind: "ours" };
  const refreshed = parseInstant(record.refreshed);
  if (refreshed === null) return { kind: "stale", record };
  const holder = parseProcess(record.process);
  if (holder && whichMac(record.process, me.host) === "this" && !processAlive(holder.pid))
    return { kind: "dead", record };
  const age = now.getTime() - refreshed;
  if (age > STALE_MS) return { kind: "stale", record };
  return { kind: "held", record, clockAhead: -age > SKEW_MS };
}

/** Where the record sits in the tab: its 0-based row, and the 0-based column of each field. */
export interface RecordAt {
  row: number;
  columns: Record<keyof LockRecord, number>;
}

/** The record in the tab's rows: the first row under the header, with its columns found by name. */
export function readRecord(rows: readonly (readonly string[])[]): RecordAt & { record: LockRecord } {
  const header = findHeader(rows, RUN_LOCK_HEADERS);
  const row = header.rowIndex + 1;
  const cells = rows[row] ?? [];
  const columns = {} as Record<keyof LockRecord, number>;
  const record = {} as LockRecord;
  for (const name of RUN_LOCK_HEADERS) {
    const col = header.columns[name]!;
    columns[FIELD[name]] = col;
    record[FIELD[name]] = cells[col] ?? "";
  }
  return { row, columns, record };
}

/** The writes that put the whole record in its row at once; a blank field clears its cell. */
export function recordWrites(record: LockRecord, at: RecordAt): CellWrite[] {
  return RUN_LOCK_HEADERS.map((name) => {
    const text = record[FIELD[name]];
    return {
      row: at.row,
      col: at.columns[FIELD[name]],
      value: text === "" ? { kind: "clear" } : { kind: "text", text },
    };
  });
}

/** The record with every field blank: the lock is free. */
export const FREE_RECORD: LockRecord = {
  run: "",
  person: "",
  via: "",
  what: "",
  started: "",
  refreshed: "",
  step: "",
  process: "",
};

/** Who is claiming the lock, and from where. */
export interface Claimant {
  /** The Google account's display name and email. */
  person: string;
  /** `app` or `CLI <tool> <command>`. */
  via: string;
  /** The run in plain words. */
  what: string;
  /** This Mac: its name and letters (macHost). */
  host: string;
  /** This process's number. */
  pid: number;
}

/** The record a new run writes to claim the lock. `hex` is six random hex digits; `offsetMinutes` is local time's offset from UTC. */
export function claim(who: Claimant, at: { now: Date; offsetMinutes: number; hex: string }): LockRecord {
  const iso = localIso(at.now, at.offsetMinutes);
  return {
    run: newRunId(at.now, at.offsetMinutes, at.hex),
    person: who.person,
    via: who.via,
    what: scrubBankIds(who.what),
    started: iso,
    refreshed: iso,
    step: "",
    process: `${who.host}:${who.pid}`,
  };
}

/** A run ID, `<YYYYMMDD>-<HHMMSS>-<6 hex>` in local time: it sorts as text and is unique without asking anyone. */
export function newRunId(now: Date, offsetMinutes: number, hex: string): string {
  const iso = localIso(now, offsetMinutes);
  return `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}-${hex}`;
}

/** The instant as ISO 8601 in local time, to the second, with its offset: "2026-11-14T16:30:00+01:00". */
export function localIso(now: Date, offsetMinutes: number): string {
  const local = new Date(now.getTime() + offsetMinutes * 60_000).toISOString().slice(0, 19);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${local}${sign}${hh}:${mm}`;
}

/** "A run is going", and that it's on another Mac when the record says so for sure: `host` is this one. */
function going(record: LockRecord, host: string): string {
  return whichMac(record.process, host) === "another" ? "A run is going on another Mac" : "A run is going";
}

/** Why a run on the Mac `host` can't take the lock another run holds. */
export function refusal(
  held: { record: LockRecord; clockAhead: boolean },
  dateFormat: DateFormat,
  host: string,
): string {
  const { record } = held;
  const started = startedAt(record.started, dateFormat);
  const step = clean(record.step);
  return [
    `${going(record, host)}: ${clean(record.what)}, started by ${clean(record.person)} (${clean(record.via)})${started}.`,
    step ? ` ${step}.` : "",
    " Try again when it finishes.",
    held.clockAhead ? " The clock on the Mac running it looks wrong, so it won't time out on its own." : "",
  ].join("");
}

/** What a run says when it takes over a stale or dead record. */
export function takeoverNote(record: LockRecord, dateFormat: DateFormat): string {
  const step = clean(record.step);
  const where = step ? `at ${step}` : "before its first step";
  return `The last run (${clean(record.what)}, started by ${clean(record.person)}${startedAt(record.started, dateFormat)}) stopped ${where}. What it did is kept.`;
}

/** A field as a message shows it: trimmed, with any bank identifier scrubbed (the row can be edited by hand). */
function clean(text: string): string {
  return scrubBankIds(text.trim());
}

/** The banner of the app on the Mac `host` while a run holds the lock. */
export function bannerText(record: LockRecord, dateFormat: DateFormat, host: string): string {
  const step = clean(record.step);
  return [
    `${going(record, host)}: ${clean(record.what)}, started by ${clean(record.person)}${startedAt(record.started, dateFormat)}.`,
    step ? ` ${step}.` : "",
    " You can look around; changes wait until it finishes.",
  ].join("");
}

/** What a dry run or read-only tool prints while another run holds the lock. */
export function dryRunWarning(record: LockRecord, dateFormat: DateFormat): string {
  const since = timeOn(record.started, dateFormat);
  return `A run is going (${clean(record.what)}, ${clean(record.person)}${since ? `, since ${since}` : ""}); this dry run reads a sheet that may change`;
}

/** " at 16:15 on 14.11.2026" in the holder's own time, from an ISO 8601 instant; "" when it isn't one. */
function startedAt(text: string, dateFormat: DateFormat): string {
  const at = timeOn(text, dateFormat);
  return at ? ` at ${at}` : "";
}

/** "16:15 on 14.11.2026" in the holder's own time, from an ISO 8601 instant; null when it isn't one. */
function timeOn(text: string, dateFormat: DateFormat): string | null {
  const trimmed = text.trim();
  if (parseInstant(trimmed) === null) return null;
  const [year, month, day, time] = [
    trimmed.slice(0, 4),
    trimmed.slice(5, 7),
    trimmed.slice(8, 10),
    trimmed.slice(11, 16),
  ];
  const date = formatDateIn(dateFormat, { year: Number(year), month: Number(month), day: Number(day) });
  return `${time} on ${date}`;
}

/** A record not refreshed for longer than this is stale. */
export const STALE_MS = 10 * 60_000;

/** A Refreshed further ahead of now than this means the holder's clock looks wrong. */
const SKEW_MS = 2 * 60_000;

/** The Mac and the process number in a record's Process; null when it isn't `<Mac>:<process number>`. */
function parseProcess(text: string): { host: string; pid: number } | null {
  const match = /^(.+):(\d+)$/.exec(text.trim());
  return match ? { host: match[1]!, pid: Number(match[2]) } : null;
}

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/** Milliseconds since the epoch of an ISO 8601 instant with an offset; null for anything else. */
function parseInstant(text: string): number | null {
  const trimmed = text.trim();
  if (!ISO_WITH_OFFSET.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : ms;
}
