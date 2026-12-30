// A needs-attention item's key, `<kind>/<subject>` with `#<fingerprint>` for the kinds that have one: how an item is
// known from one run to the next, and on both Macs. Pure.
//
// The tool spreadsheet stores this text, so the written form never changes. A change to it needs a version in front,
// which this version reads as unknown. A new kind or a new type of subject needs none: it changes no existing key.
//
//   row:<tab title>|<DD.MM.YYYY>|<cents>|<n>   a bank line; n is its place among equal lines (bank-lines.ts)
//   file:<file ID>                             a Drive file
//   month:<YYYY-MM>                            a month
//   perm:<file ID>|<permission ID>             one grant of access to a Drive file
//
// A key is read from its end: a tab title may hold any character, and nothing after it can hold a "|" or a "#".

import { createHash } from "node:crypto";
import { scrubBankIds, scrubGoogleId } from "../bank-ids";
import { type CalendarDate, formatDate, tryParseDate } from "../dates";
import { KINDS, type Kinds } from "./kinds";

export interface RowSubject {
  type: "row";
  /** The month tab's title, as the sheet has it. */
  tab: string;
  date: CalendarDate;
  /** The amount without its sign, as month tabs hold it. */
  cents: number;
  /** Its place, from 1, among the tab's lines with the same date and amount. */
  place: number;
}

export type Subject =
  | RowSubject
  | { type: "file"; fileId: string }
  | { type: "month"; year: number; month: number }
  | { type: "permission"; fileId: string; permissionId: string };

export interface ItemKey {
  /** A kind's number. */
  kind: number;
  subject: Subject;
  /** Seven letters from `fingerprintOf`; null for a kind that has none. */
  fingerprint: string | null;
}

const KIND = /^([1-9]\d*)\/([\s\S]+)$/;
const FINGERPRINT = /^([\s\S]+)#([a-z]{7})$/;
const ROW = /^row:([\s\S]+)\|(\d{2}\.\d{2}\.\d{4})\|(0|[1-9]\d*)\|([1-9]\d*)$/;
const FILE = /^file:([^\s|#]+)$/;
const MONTH = /^month:([1-9]\d{3})-(0[1-9]|1[0-2])$/;
const PERMISSION = /^perm:([^\s|#]+)\|([^\s|#]+)$/;

/**
 * The key as the tab stores it. The tab title is a person's text, so any bank identifier in it is replaced; a Google ID
 * keeps a bare run of digits. The date, the cents and the place are the tool's own, so eight digits of cents stay.
 * Throws on a key `parseKey` wouldn't read back to the same text.
 */
export function formatKey(key: ItemKey, kinds: Kinds = KINDS): string {
  const text = keyText(key);
  const back = parseKey(text, kinds);
  if (back === null || keyText(back) !== text) {
    throw new Error(`This version can't write a key of kind ${key.kind} for a ${key.subject.type} subject`);
  }
  return text;
}

/** The key in the text, or null when this version can't read it: another kind, subject or form, or a typing slip. */
export function parseKey(text: string, kinds: Kinds = KINDS): ItemKey | null {
  const [, number, rest] = KIND.exec(text) ?? [];
  const kind = kinds.get(Number(number));
  if (kind === undefined || rest === undefined) return null;
  const [, body, fingerprint] = kind.fingerprint ? (FINGERPRINT.exec(rest) ?? []) : [rest, rest, null];
  if (body === undefined || fingerprint === undefined) return null;
  const subject = parseSubject(body);
  if (subject === null || !kind.subjects.includes(subject.type)) return null;
  return { kind: kind.number, subject, fingerprint };
}

function keyText({ kind, subject, fingerprint }: ItemKey): string {
  return `${kind}/${subjectText(subject)}${fingerprint === null ? "" : `#${fingerprint}`}`;
}

function subjectText(s: Subject): string {
  switch (s.type) {
    case "row":
      return `row:${scrubBankIds(s.tab)}|${formatDate(s.date)}|${s.cents}|${s.place}`;
    case "file":
      return `file:${scrubGoogleId(s.fileId)}`;
    case "month":
      return `month:${s.year}-${String(s.month).padStart(2, "0")}`;
    case "permission":
      return `perm:${scrubGoogleId(s.fileId)}|${scrubGoogleId(s.permissionId)}`;
  }
}

/** A bank line's part of a key, the same whichever kind is on it: it tells whether two items name the same line. */
export function bankLineKey(subject: RowSubject): string {
  return subjectText(subject);
}

/** The bank line `bankLineKey` named, or null when it never made that text. */
export function parseBankLineKey(text: string): RowSubject | null {
  const subject = parseSubject(text);
  return subject?.type === "row" && bankLineKey(subject) === text ? subject : null;
}

function parseSubject(text: string): Subject | null {
  const row = ROW.exec(text);
  if (row) {
    const date = tryParseDate(row[2]!);
    const [cents, place] = [Number(row[3]), Number(row[4])];
    if (date === null || !Number.isSafeInteger(cents) || !Number.isSafeInteger(place)) return null;
    return { type: "row", tab: row[1]!, date, cents, place };
  }
  const file = FILE.exec(text);
  if (file) return { type: "file", fileId: file[1]! };
  const month = MONTH.exec(text);
  if (month) return { type: "month", year: Number(month[1]), month: Number(month[2]) };
  const permission = PERMISSION.exec(text);
  if (permission) return { type: "permission", fileId: permission[1]!, permissionId: permission[2]! };
  return null;
}

/** An item's ID for the screens: its key's text in base64url, which a page's address carries as it is. */
export function itemIdOf(keyText: string): string {
  return Buffer.from(keyText, "utf8").toString("base64url");
}

/** The key's text in an item's ID, or null when `itemIdOf` never made that ID. */
export function keyTextOf(id: string): string | null {
  const text = Buffer.from(id, "base64url").toString("utf8");
  return text !== "" && itemIdOf(text) === id ? text : null;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const FINGERPRINT_LETTERS = 7;

/**
 * What an item saw, as seven letters: the same parts in the same order always give the same letters, and any change to
 * a part gives others. Letters only, so the bank-identifier scrub never takes one for an account number. A dismissed
 * item stays dismissed by it, so how it is made never changes, nor may the parts a kind gives it.
 */
export function fingerprintOf(parts: readonly string[]): string {
  const digest = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  let left = BigInt(`0x${digest.slice(0, 16)}`);
  const base = BigInt(LETTERS.length);
  let letters = "";
  for (let i = 0; i < FINGERPRINT_LETTERS; i++) {
    letters += LETTERS[Number(left % base)]!;
    left /= base;
  }
  return letters;
}
