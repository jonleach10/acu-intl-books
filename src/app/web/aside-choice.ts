// What a receipt is when it belongs on no bank line: the three reasons to set it aside, and for a copy, what it is a copy
// of. A part of the Receipts screen's view model (receipts-view.ts), one for each receipt. The first two reasons send on one
// click. A Copy opens the pick, and the pick sends.

import type { AsideReason, ReceiptLine, ReceiptLineName, ScanDetail, SetAsideBody, WaitingReceipt } from "../api";
import { type LineAction, type LineChoice, lineId, lineReducer, LINE_WORDS, NO_CHOICE } from "./line-choice";

/** What each reason says once it is done: "Set aside: Not a receipt". */
export const ASIDE_NAMES: Readonly<Record<AsideReason, string>> = {
  "not-a-receipt": "Not a receipt",
  "not-ours": "The program didn't pay",
  copy: "A copy",
};

export const ASIDE_WORDS = {
  title: "What is it?",
  open: "It's Something Else",
  copyTitle: "What is it a copy of?",
  pick: "It's a Copy of This",
  lines: "Bank lines with a receipt",
  receipts: "Receipts with no decision yet",
  saving: "Receipts still being saved",
  none: "No receipt fits.",
  sameReason: "If you set the other one aside already, give this one the same reason.",
  pdf: "Open the PDF",
  finish: "Finish",
} as const;

/** The buttons, and what each is for. */
const REASONS: readonly { reason: AsideReason; label: string; says: string }[] = [
  { reason: "not-a-receipt", label: "Not a Receipt", says: "A booking, a reminder or a summary" },
  { reason: "not-ours", label: "The Program Didn't Pay", says: "Somebody paid it themselves" },
  { reason: "copy", label: "A Copy", says: "The same receipt is here already" },
];

/** The most receipts that are listed at once. */
const MOST_SHOWN = 30;

export interface AsideChoice {
  /** It's Something Else was clicked. With no line to file on, the reasons are there anyway. */
  isOpen: boolean;
  /** A Copy was clicked. */
  isCopy: boolean;
  /** Its search. No line is ever picked in it. */
  find: LineChoice;
}

export const NOTHING_ASIDE: AsideChoice = { isOpen: false, isCopy: false, find: NO_CHOICE };

export type AsideAction =
  /** It's Something Else: opens the reasons, or folds them. */
  | { type: "open" }
  /** A Copy: opens what it may be a copy of, or folds it. */
  | { type: "copy" }
  | Extract<LineAction, { type: "typed" | "searching" | "found" | "search-failed" }>;

export function asideReducer(choice: AsideChoice, action: AsideAction): AsideChoice {
  switch (action.type) {
    case "open":
      return { ...choice, isOpen: !choice.isOpen, isCopy: false };
    case "copy":
      return { ...choice, isCopy: !choice.isCopy };
    default: {
      const find = lineReducer(choice.find, action, null);
      return find === choice.find ? choice : { ...choice, find };
    }
  }
}

export interface CopyPick {
  id: string;
  /** For the button, beside its words. */
  name: string;
  copyOf: NonNullable<SetAsideBody["copyOf"]>;
}

export interface AsideView {
  /** The button that opens the reasons, and folds them; null when they are there anyway. */
  opener: { isOpen: boolean } | null;
  /** Empty while they are folded. */
  reasons: { reason: AsideReason; label: string; says: string; isOpen: boolean | null }[];
  copy: {
    text: string;
    /** How the search goes, or that nothing fits. */
    says: string | null;
    failure: string | null;
    problemId?: string;
    lines: (CopyPick & { line: ReceiptLine })[];
    receipts: (CopyPick & { address: string })[];
    /** Those in the line that will be on a bank line by the time of this one's turn. */
    saving: (CopyPick & { address: string })[];
  } | null;
}

type Other = Pick<WaitingReceipt, "scan" | "what">;
/**
 * `waiting`: the receipts with no decision yet, those left for later first and those that wait for the bank last. `saving`:
 * those in the line, with the bank line each goes on. `onCash`: those in it that go on the Cash tab, where a copy can't name
 * one.
 */
interface Others {
  waiting: readonly Other[];
  saving: readonly (Other & { line: ReceiptLineName })[];
  onCash: readonly Other[];
}

/** Why a receipt that is still being filed on the Cash tab isn't among those to pick. */
function notNamed(those: readonly Other[]): string[] {
  const [first] = those;
  if (first === undefined) return [];
  const is = those.length === 1 ? `${first.what} is` : `${those.length} receipts are`;
  return [
    `${is} still being filed on the Cash tab. If this is a copy of ${those.length === 1 ? "it" : "one"}, click Leave for Later, and tell support.`,
  ];
}

export function asideView(
  { isOpen, isCopy, find }: AsideChoice,
  detail: ScanDetail,
  others: Others,
  canFile: boolean,
): AsideView {
  const opener = canFile ? { isOpen } : null;
  if (canFile && !isOpen) return { opener, reasons: [], copy: null };
  const reasons = REASONS.map((r) => ({ ...r, isOpen: r.reason === "copy" ? isCopy : null }));
  return { opener, reasons, copy: isCopy ? copyView(find, detail, others) : null };
}

function copyView({ text, search }: LineChoice, detail: ScanDetail, others: Others): AsideView["copy"] {
  const { found, failure, problemId } = search;
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Before anything is typed, those that the app thinks of by itself.
  const lines = ((words.length === 0 ? detail.bank?.lines : found?.lines) ?? []).filter((l) => l.takenBy !== null);
  const fits = ({ what }: Other) => words.every((w) => what.toLowerCase().includes(w));
  const fitting = others.waiting.filter(fits);
  // The last one first: a copy often comes right after its original.
  const saving = others.saving.filter(fits).slice(-MOST_SHOWN).reverse();
  const receipts = fitting.slice(0, MOST_SHOWN);
  const isWaiting = words.length > 0 && found === null && failure === null;
  const isNothing = failure === null && lines.length + receipts.length + saving.length === 0;
  const cut = [
    ...(lines.length > 0 && words.length > 0 && found?.says ? [found.says] : []),
    ...(fitting.length > MOST_SHOWN
      ? [`The first ${MOST_SHOWN} of ${fitting.length} receipts. Type more to find yours.`]
      : []),
    ...notNamed(others.onCash.filter(fits)),
  ];
  return {
    text,
    says: isWaiting ? LINE_WORDS.searching : cut.join(" ") || (isNothing ? ASIDE_WORDS.none : null),
    failure,
    problemId,
    lines: lines.map((line) => ({ id: lineId(line), name: line.name, copyOf: nameOf(line), line })),
    receipts: receipts.map((of) => pickOf(of, { scan: of.scan })),
    saving: saving.map((of) => pickOf(of, of.line)),
  };
}

const pickOf = ({ scan, what }: Other, copyOf: CopyPick["copyOf"]) => ({
  id: scan,
  name: what,
  copyOf,
  address: `/api/scans/${encodeURIComponent(scan)}/pdf`,
});

const nameOf = ({ year, key }: ReceiptLineName): ReceiptLineName => ({ year, key });
