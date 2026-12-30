// The bank lines a loose receipt names, and why, as its item stores them. Pure.
//
// The tool spreadsheet stores this, so a change to it needs a new version. It is for the registry of kinds, which loads
// before the tools do, so nothing here imports the registry.

import { formatDate, tryParseDate } from "../dates";
import type { Held, HoldsCodec } from "./holds";
import type { RowSubject } from "./key";

/** `choice`: lines with no receipt that it may belong to. `copy`: filled lines whose receipt it may be a copy of. */
export type NamedAs = "choice" | "copy";

export interface NamedLines {
  as: NamedAs;
  lines: StoredBankLine[];
  /**
   * The word filing has for it, such as `cash` or `undone`. A receipt paid in cash doesn't wait for the bank, and this is
   * all that says so.
   */
  why?: string;
}

/** A bank line as an item's own key names one. The cents are a number, so the scrub never takes them for an account's. */
interface StoredBankLine {
  tab: string;
  /** `DD.MM.YYYY`. */
  date: string;
  cents: number;
  place: number;
}

export const NAMED_LINES: HoldsCodec<NamedLines> = {
  version: 1,
  googleIds: [],
  read({ as, lines, why }) {
    if ((as !== "choice" && as !== "copy") || !Array.isArray(lines)) return null;
    if (why !== undefined && !(typeof why === "string" && /^[a-z]+(-[a-z]+)*\??$/.test(why))) return null;
    const read = lines.map(readLine);
    return read.every((line) => line !== null) ? { as, lines: read, ...(why === undefined ? {} : { why }) } : null;
  },
};

/** Why a scan couldn't be read, as its item stores it. */
export const COULDNT_READ_BECAUSE: HoldsCodec<{ message: string }> = {
  version: 1,
  googleIds: [],
  read({ message }) {
    return typeof message === "string" && message.trim() !== "" ? { message } : null;
  },
};

/** What a Holds that NAMED_LINES read names; null when it holds nothing that can be read. */
export function namedIn(holds: Held): { as: NamedAs; lines: RowSubject[]; why: string | undefined } | null {
  if (holds.state !== "read") return null;
  const { as, lines, why } = holds.data as NamedLines;
  return { as, why, lines: lines.map((line) => ({ type: "row", ...line, date: tryParseDate(line.date)! })) };
}

/** Whether an item is about a receipt paid in cash: the bank never has a line for it, so there is nothing to wait for. */
export function isPaidInCash(holds: Held): boolean {
  return holds.state === "read" && (holds.data as Partial<NamedLines>).why === "cash";
}

function readLine(value: unknown): StoredBankLine | null {
  const { tab, date, cents, place } = (typeof value === "object" ? (value ?? {}) : {}) as Record<string, unknown>;
  if (typeof tab !== "string" || tab.trim() === "" || !isDate(date) || !isWhole(cents, 0) || !isWhole(place, 1)) {
    return null;
  }
  return { tab, date, cents, place };
}

function isDate(value: unknown): value is string {
  const date = typeof value === "string" ? tryParseDate(value) : null;
  return date !== null && formatDate(date) === value;
}

function isWhole(value: unknown, from: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= from;
}
