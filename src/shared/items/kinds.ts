// The twelve kinds of needs-attention item, in one registry. Pure. A kind's number is stored in every key and line, so
// a number is never given to another kind. A kind a later version adds isn't here, and its lines read as unknown.

import type { Program } from "../program";
import type { HoldsCodec } from "./holds";
import { COULDNT_READ_BECAUSE, NAMED_LINES } from "./named-lines";
import { RULE_PROPOSAL } from "./rule-proposal";

/** What an item is about: a bank line, a Drive file, a month, or one person's or link's access to a Drive file. */
export type SubjectType = "row" | "file" | "month" | "permission";

export interface KindSpec {
  number: number;
  /** As the list shows it. */
  name: string;
  /** live: worked out from the sheet on every read, with a line only once the admin acts. stored: a run adds its line. */
  source: "live" | "stored";
  /** How long it waits before it needs the admin, and the day it counts from; null needs the admin at once. */
  wait: {
    days: keyof Pick<Program, "waitForReceiptDays" | "waitForBankDays" | "waitForClaudeDays">;
    from: "booking date" | "month's last day" | "wait from";
  } | null;
  dismissable: boolean;
  /** The subjects its key may have. */
  subjects: readonly SubjectType[];
  /** Whether its key ends in a fingerprint, so that a change makes a new item. */
  fingerprint: boolean;
  /** What its Holds contains, once the kind registers it. */
  holds?: HoldsCodec;
  /** What the list says of it, and what to do next, true of every item of the kind; none when the item has its own. */
  says?: string;
}

export type Kinds = ReadonlyMap<number, KindSpec>;

const RECEIPT_WAIT = "waitForReceiptDays";

const SPECS: readonly KindSpec[] = [
  {
    number: 1,
    name: "Missing Receipt",
    says: "It has no receipt yet. Put the receipt in the receipts inbox in Google Drive, and a run brings it in. If it's lost, make a Missing Receipt Form on its bank line.",
    source: "live",
    wait: { days: RECEIPT_WAIT, from: "booking date" },
    dismissable: false,
    subjects: ["row"],
    fingerprint: false,
  },
  {
    number: 2,
    name: "Receipt With No Row",
    says: "It isn't on a line in the finance sheet yet. Once its bank line is there, file it in Receipts. If the app can't, tell support which line it is.",
    holds: NAMED_LINES,
    source: "stored",
    wait: { days: "waitForBankDays", from: "wait from" },
    dismissable: false,
    subjects: ["file"],
    fingerprint: false,
  },
  {
    number: 3,
    name: "Unsure Match",
    says: "It isn't clear which bank line it belongs to. Look at it in Receipts. If the app can't file it there, tell support which line it is.",
    holds: NAMED_LINES,
    source: "stored",
    wait: null,
    dismissable: false,
    subjects: ["file"],
    fingerprint: false,
  },
  {
    number: 4,
    name: "Couldn't Read",
    says: "It couldn't be read.",
    holds: COULDNT_READ_BECAUSE,
    source: "stored",
    wait: null,
    dismissable: false,
    subjects: ["file"],
    fingerprint: false,
  },
  {
    number: 5,
    name: "Waiting to Read Too Long",
    says: "It's still waiting to be read.",
    source: "stored",
    wait: { days: "waitForClaudeDays", from: "wait from" },
    dismissable: false,
    subjects: ["file"],
    fingerprint: false,
  },
  {
    number: 6,
    name: "Personal Card?",
    says: "It may have been paid with a personal card.",
    source: "stored",
    wait: null,
    dismissable: false,
    subjects: ["file"],
    fingerprint: false,
  },
  {
    number: 7,
    name: "No Category",
    says: "It has no Category.",
    source: "live",
    wait: null,
    dismissable: false,
    subjects: ["row"],
    fingerprint: false,
  },
  {
    number: 8,
    name: "Amazon Invoices to Check",
    says: "Its Amazon invoices need a check.",
    source: "stored",
    wait: null,
    dismissable: false,
    subjects: ["row"],
    fingerprint: true,
  },
  {
    number: 9,
    name: "Recheck Proposal",
    says: "When the vendor rule was saved, this held something else than the rule gives. Change it here, or dismiss this.",
    holds: RULE_PROPOSAL,
    source: "stored",
    wait: null,
    dismissable: true,
    subjects: ["row"],
    fingerprint: true,
  },
  {
    number: 10,
    name: "Cash Unaccounted",
    source: "live",
    wait: { days: RECEIPT_WAIT, from: "month's last day" },
    dismissable: false,
    subjects: ["month"],
    fingerprint: false,
  },
  {
    number: 11,
    name: "Possible Duplicate or Missing Chip",
    says: "It may be a duplicate, or its receipt link may be missing.",
    source: "stored",
    wait: null,
    dismissable: true,
    subjects: ["file", "row"],
    fingerprint: true,
  },
  {
    number: 12,
    name: "Sharing",
    says: "Check who can open this in Drive.",
    source: "stored",
    wait: null,
    dismissable: true,
    subjects: ["permission"],
    fingerprint: true,
  },
];

/** The kinds this version knows, by number. */
export const KINDS: Kinds = new Map(SPECS.map((k) => [k.number, k]));

/** The kinds that can sit on a bank line, most specific first. */
const ON_A_BANK_LINE = [8, 9, 11, 1, 7];

/** Of the kinds one bank line has, the one it shows under; null when none of them can sit on a bank line. */
export function mostSpecificKind(kinds: readonly number[]): number | null {
  return ON_A_BANK_LINE.find((k) => kinds.includes(k)) ?? null;
}
