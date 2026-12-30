// Which other bank line a receipt goes on: the search for it, the line that was picked, and what filing it there would
// do. A part of the Receipts screen's view model (receipts-view.ts), one for each receipt. Picking a line files nothing: the
// line then stands where the suggested one stood, with an offer of its own.

import type { FoundBankLines, LineOffer, PossibleReceiptLine, ReceiptLine, ReceiptLineName, ScanDetail } from "../api";

/** The search asks once the typing has stopped for this long. */
const TYPED_MS = 300;
const IN_FRONT = "This is the one above.";

export const LINE_WORDS = {
  another: "Another Line",
  pick: "Pick This Line",
  search: "Vendor, date or amount",
  searching: "Searching...",
  checking: "Checking this bank line...",
  ready: "This bank line is ready. Click Yes, File It to file the receipt.",
  tryAgain: "Try Again",
} as const;

export interface LineChoice {
  /** Another Line was clicked. With no line to file on, the choice is there anyway. */
  isOpen: boolean;
  /** What stands in the search field. */
  text: string;
  search: {
    /** The newest request, by number, or null when it has to be asked. */
    n: number | null;
    /** What was asked for last. */
    of: string;
    /** The newest answer. It stays until the next one is here. */
    found: FoundBankLines | null;
    failure: string | null;
    /** With `failure`: the problem to report. */
    problemId?: string;
  };
  picked: {
    line: ReceiptLine;
    n: number | null;
    /** What filing it there would do. Null for a line the receipt's page has an offer for, and until it came. */
    answer: LineOffer | null;
    /** False when it has to be asked again before anything is filed. */
    fresh: boolean;
    failure: string | null;
    /** With `failure`: the problem to report. */
    problemId?: string;
  } | null;
}

export const NO_CHOICE: LineChoice = {
  isOpen: false,
  text: "",
  search: { n: null, of: "", found: null, failure: null },
  picked: null,
};

export type LineAction =
  /** Another Line: opens the choice, or folds it. */
  | { type: "another" }
  | { type: "typed"; text: string }
  | { type: "searching"; n: number; q: string }
  | { type: "found"; n: number; found: FoundBankLines }
  | { type: "search-failed"; n: number; message: string; problemId?: string }
  /** `line` is a LinePick's. */
  | { type: "picked"; line: string }
  | { type: "offer-asked"; n: number }
  | { type: "offered"; n: number; answer: LineOffer }
  | { type: "offer-failed"; n: number; message: string; problemId?: string };

/** What names a line on the screen. */
export const lineId = ({ year, key }: ReceiptLineName): string => `${year} ${key}`;

export function lineReducer(choice: LineChoice, action: LineAction, detail: ScanDetail | null): LineChoice {
  const { search, picked } = choice;
  switch (action.type) {
    case "another":
      return { ...choice, isOpen: !choice.isOpen };
    case "typed": {
      // A space more or less asks nothing new. After a failure, the same words are Try Again's.
      if (action.text.trim() === choice.text.trim() && search.failure === null) return { ...choice, text: action.text };
      const found = action.text.trim() === "" ? null : search.found;
      return { ...choice, text: action.text, search: { ...search, n: null, found, failure: null } };
    }
    case "searching":
      return { ...choice, search: { ...search, n: action.n, of: action.q, failure: null } };
    case "found":
      return action.n === search.n ? { ...choice, search: { ...search, found: action.found } } : choice;
    case "search-failed":
      return action.n === search.n
        ? { ...choice, search: { ...search, found: null, failure: action.message, problemId: action.problemId } }
        : choice;
    case "picked": {
      const shown = [...(detail?.bank?.lines ?? []), ...(search.found?.lines ?? []), ...(picked ? [picked.line] : [])];
      // The receipt's page may be older than the search: the line as any of them has it free will do, and its offer says
      // what is so.
      const line = shown.find((l) => lineId(l) === action.line && l.taken === null);
      if (line === undefined) return choice;
      return { ...choice, isOpen: false, picked: { line, n: null, answer: null, fresh: false, failure: null } };
    }
    // An offer that comes late, for a line picked before, has another number.
    case "offer-asked":
      return picked === null ? choice : { ...choice, picked: { ...picked, n: action.n, failure: null } };
    case "offered":
      return picked?.n === action.n ? { ...choice, picked: { ...picked, answer: action.answer, fresh: true } } : choice;
    case "offer-failed":
      return picked?.n === action.n
        ? { ...choice, picked: { ...picked, failure: action.message, problemId: action.problemId } }
        : choice;
  }
}

/** The lines may be otherwise by now: what was found and offered stays on screen, and is asked for again. */
export function staleChoice(choice: LineChoice): LineChoice {
  const { search, picked } = choice;
  return {
    ...choice,
    search: { ...search, n: null, failure: null },
    picked: picked && { ...picked, n: null, fresh: false, failure: null },
  };
}

/** What the search has to ask for now, and after how long. */
export function searchToAsk({ text, search }: LineChoice): { q: string; afterMs: number } | null {
  const q = text.trim();
  if (q === "" || search.n !== null || search.failure !== null) return null;
  return { q, afterMs: q === search.of ? 0 : TYPED_MS };
}

export interface PickedLine {
  line: ReceiptLine & Partial<Pick<PossibleReceiptLine, "foundBy" | "receiptSays" | "suggested" | "whyNot">>;
  offer: LineOffer | null;
  fresh: boolean;
  failure: string | null;
  problemId?: string;
}

/** The picked line with its offer: the receipt's page's own when it has one, else the one that was asked for. */
export function pickedLine({ picked }: LineChoice, detail: ScanDetail | null): PickedLine | null {
  if (picked === null) return null;
  const { line, answer, fresh, failure, problemId } = picked;
  const own = detail?.bank?.lines.find((l) => lineId(l) === lineId(line));
  if (own?.file) return { line: own, offer: { offer: own.file, why: null }, fresh: true, failure: null };
  return { line: own ?? line, offer: answer, fresh, failure, problemId };
}

/** The line whose offer has to be asked for now. */
export function offerToAsk(choice: LineChoice, detail: ScanDetail | null): ReceiptLineName | null {
  const { picked } = choice;
  if (picked === null || picked.n !== null || picked.failure !== null) return null;
  return pickedLine(choice, detail)!.fresh ? null : picked.line;
}

/** A line to choose. `canPick` is false for one that has a receipt. */
export interface LinePick {
  id: string;
  line: ReceiptLine;
  says: string | null;
  canPick: boolean;
}

export interface LineChoiceView {
  /** The next best ones, without the one that is in front. */
  lines: LinePick[];
  text: string;
  /** Those the search found, without the ones in `lines`. */
  found: LinePick[];
  /** Under the field: how the search goes, or how many bank lines fit. */
  says: string | null;
  failure: string | null;
  problemId?: string;
}

export function lineChoiceView(
  { text, search }: LineChoice,
  detail: ScanDetail,
  inFront: ReceiptLineName | null,
): LineChoiceView {
  const isOther = (line: ReceiptLine) => inFront === null || lineId(line) !== lineId(inFront);
  const { found, failure, problemId } = search;
  const isWaiting = text.trim() !== "" && found === null && failure === null;
  const all = found?.lines ?? [];
  // The receipt's page may be older than the search: a line that has no receipt any more is listed where it can be picked.
  const isFree = (line: ReceiptLine) => all.some((l) => lineId(l) === lineId(line) && l.taken === null);
  const best = (detail.bank?.lines ?? []).filter((line) => isOther(line) && (line.taken === null || !isFree(line)));
  const more = all.filter((line) => !best.some((l) => lineId(l) === lineId(line)));
  return {
    lines: best.map((line) => toPick(line, line.foundBy)),
    text,
    found: more.map((line) => (isOther(line) ? toPick(line, null) : { ...toPick(line, IN_FRONT), canPick: false })),
    says: isWaiting ? LINE_WORDS.searching : found && (found.says ?? howMany(all.length, all.length - more.length)),
    failure,
    problemId,
  };
}

/** How many bank lines the search found, and how many of them are among the next best ones, over the field. */
function howMany(n: number, above: number): string {
  if (n === 1) return `1 bank line fits.${above === 1 ? " It's above." : ""}`;
  const where = above === 0 ? "" : ` ${above} of them ${above === 1 ? "is" : "are"} above.`;
  return `${n} bank lines fit.${where}`;
}

const toPick = (line: ReceiptLine, says: string | null): LinePick => ({
  id: lineId(line),
  line,
  says: line.taken ?? says,
  canPick: line.taken === null,
});
