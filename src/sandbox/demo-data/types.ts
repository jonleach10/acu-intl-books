// What the demo data generator gives a sandbox run: every input of a monthly cycle, in the real formats.

import type { ColumnValidation } from "../../shared/google/sheets";
import type { CellInfo } from "../../shared/sheet-cells";
import type { AliasTable } from "../../tools/import-bank-statement/aliases";
import type { GmailPart } from "../../tools/receipts-inbox/email";
import type { RawReading } from "../../tools/receipts-inbox/manifest";

export type DemoProfile = "sandbox";

/** The values a run passes to the tools' options, as config.json would give them. */
export interface DemoConfig {
  /** config.vendorName. */
  vendorName: string;
  /** config.personalCards: last four digits. */
  personalCards: string[];
  /** config.matchWindowDays, for amazon-receipts. */
  matchWindowDays: number;
  /** The Gmail label pull-email reads. */
  gmailLabel: string;
  /** The run's clock, as an ISO time, for options such as runImport's `now`. */
  now: string;
  /** The day the data is made for, DD.MM.YYYY: a record's cover date. */
  today: string;
  /** The months the data covers, all in one year. */
  year: number;
  months: number[];
}

export interface DemoBank {
  /** As the bank names an export; the import masks the IBAN in it. */
  fileName: string;
  /** The CSV, as the bank exports it. */
  text: string;
}

export interface StartingSheet {
  tabs: DemoTab[];
}

export interface DemoTab {
  title: string;
  hidden: boolean;
  grid: CellInfo[][];
  /** The Category dropdown; empty on tabs that have none. */
  validation: ColumnValidation;
}

/** A PDF and its checksum, as Drive lists it. */
export interface DemoFile {
  name: string;
  bytes: Uint8Array;
  md5: string;
}

/** A paper scan in Drive: in the receipts inbox, or a batch scan in the folder above it for `split`. */
export interface DemoScan extends DemoFile {
  folder: "inbox" | "inbox-parent";
}

/** A labelled record (receipts-inbox `record`): the spec a person writes, and the PDF it makes. */
export interface DemoRecord extends DemoFile {
  /** In the spec file's shape, as parseRecordSpec reads it. */
  spec: Record<string, unknown>;
}

/**
 * One document as it will sit in the receipts inbox, with what the fake reader answers for it. The table
 * the fake reader (S1-6) reads: by name for scans, split pages and records, by message and part for email.
 */
export interface DemoDocument {
  /** Its name in the inbox: the scan's own, the split page's, the email document's (inboxName), the record's. */
  name: string;
  source: "scan" | "batch-page" | "email" | "record";
  /** A reading in the manifest's shape, or why the scan can't be read. */
  reading: RawReading | { unreadable: string };
  /** A copy of another scan, as a person marks it: the kept scan's name. */
  duplicateOf?: string;
  /** For a till receipt: when it was paid, HH:MM:SS, which tells two payments of one vendor, amount and day apart. */
  time?: string;
  /** For an email document: the message and the document's part, 1-based. */
  email?: { messageId: string; part: number };
}

/** One email: its payload as Gmail gives it, and its attachments' bytes by attachment id. */
export interface DemoMessage {
  id: string;
  payload: GmailPart;
  attachments: Record<string, Uint8Array>;
}

/** The emails under the label pull-email reads, in the order Gmail lists them. */
export interface DemoGmail {
  label: string;
  messages: DemoMessage[];
}

export type PlantedCaseId =
  | "ambiguous-match"
  | "purchase-date-tie"
  | "twin-receipts"
  | "transfer-vendor-disagrees"
  | "waiting-receipt"
  | "personal-card"
  | "duplicate-scan"
  | "unreadable-scan"
  | "combined-invoices"
  | "discount-split"
  | "refund"
  | "bank-fee"
  | "cash-withdrawal"
  | "cash-payment-record"
  | "cash-carry-over"
  | "recent-no-receipt"
  | "no-category"
  | "category-filled"
  | "exchange-with-rule"
  | "exchange-without-rule"
  | "whole-euro-total"
  | "same-amount-two-vendors"
  | "vendor-not-the-rows"
  | "invoice-with-iban"
  | "invoice-proposal"
  | "invoice-proposal-two-ways";

/** A bank booking as the sheet shows it once imported; a pending one is never imported. */
export interface PlantedBooking {
  /** The booking date, or for a pending one the day it was authorised. */
  date: string;
  vendor: string;
  /** Positive, as the sheet shows it: "€18.50". */
  amount: string;
  pending?: true;
}

/** One awkward case the sandbox profile plants, for the run's summary and tests to check. */
export interface PlantedCase {
  id: PlantedCaseId;
  /** What the tools should do with it, in a sentence. */
  expect: string;
  bank: PlantedBooking[];
  /** Inbox documents, by DemoDocument name. */
  documents: string[];
  /** Amazon order IDs. */
  amazonOrders: string[];
}

export interface DemoData {
  profile: DemoProfile;
  seed: number;
  config: DemoConfig;
  bank: DemoBank;
  /** In the alias file's shape (config/vendor-aliases.json), as parseAliasTable reads it. */
  aliases: AliasTable;
  sheet: StartingSheet;
  scans: DemoScan[];
  records: DemoRecord[];
  gmail: DemoGmail;
  /** A recording in replay format version 1: its files by path inside the recording folder. */
  amazon: { files: Record<string, Uint8Array> };
  /** Every document the inbox will hold, with its intended reading. */
  documents: DemoDocument[];
  planted: PlantedCase[];
}
