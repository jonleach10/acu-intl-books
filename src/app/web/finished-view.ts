// What the screens say of the finished years, pure: which of them to read, a year's line and its months on the Months page,
// and a month's page. Nothing here has a state, and only a month that is open for changes has lines that open
// (open-month-view.ts has the buttons for that). The amounts, dates and names come from
// the server. No DOM types here, so the tests run it on Node.

import type { FinishedLine, FinishedMonth, FinishedYear, FinishedYearView, LineReceipt, MonthsView } from "../api";
import type { ReadFailure } from "./months-view";
import { openedWords } from "./open-month-view";

/** The read of one finished year, as the months' own is kept: one that failed leaves what was read before it. */
export type YearRead =
  | { state: "loading" }
  | { state: "shown"; view: FinishedYearView; failure: ReadFailure | null }
  | { state: "failed"; failure: ReadFailure };

export const FINISHED_WORDS = {
  heading: "Finished Years",
  note: "The tiles don't count them.",
  tryAgain: "Try Again",
  openReceipt: "Open Receipt",
  changing: "Open for changes",
} as const;
const NOT_NAMED = "Its date or its amount can't be read, so its Category can't be set here. Call support.";
const FILE_IT = "To file a receipt on this line, open the receipt on the Receipts page and search for this line there.";

export function afterYearFailure(read: YearRead | undefined, failure: ReadFailure): YearRead {
  return read?.state === "shown" ? { ...read, failure } : { state: "failed", failure };
}

/** The finished year that a month in the address is of, "2025-03"; null when it isn't a finished year's. */
export function finishedYearAsked(view: MonthsView | null, asked: string | null): FinishedYear | null {
  return view?.finishedYears.find(({ year }) => asked?.startsWith(`${year}-`)) ?? null;
}

/** The years to read: those that are open on the page, and the one of the month in the address. */
export function yearsToRead(view: MonthsView | null, open: readonly number[], asked: string | null): number[] {
  const wanted = [...open, finishedYearAsked(view, asked)?.year];
  return (view?.finishedYears ?? []).flatMap(({ year }) => (wanted.includes(year) ? [year] : []));
}

/** The bank lines of each month that is open for changes, as far as its year is read: a save looks for its line there too. */
export function openedMonthLines(view: MonthsView | null, reads: FinishedReads): FinishedMonth[] {
  return (view?.finishedYears ?? []).flatMap(({ year, opened }) => {
    const read = reads[year];
    return opened === null || read?.state !== "shown" ? [] : read.view.months.filter((m) => m.key === opened.key);
  });
}

export type FinishedReads = Readonly<Record<number, YearRead | undefined>>;

export interface YearCardView {
  name: string;
  finished: string;
  /** "March is open for changes"; null while no month is. */
  changing: string | null;
  open: boolean;
  /** Null while it is closed. */
  inside: {
    loading: string | null;
    failure: ReadFailure | null;
    /** `open`: it is open for changes, in words. */
    months: { key: string; name: string; note: string; open: string | null }[];
  } | null;
}

/** The year is said beside it. */
const withoutYear = (name: string): string => name.replace(/ \d{4}$/, "");

export function yearCard(
  { year, finishedOn, opened }: FinishedYear,
  open: boolean,
  read: YearRead | undefined,
): YearCardView {
  const changing = opened && `${withoutYear(opened.name)} is open for changes`;
  const card = { name: String(year), finished: `Finished on ${finishedOn}`, changing, open };
  if (!open) return { ...card, inside: null };
  return {
    ...card,
    inside: {
      loading: read === undefined || read.state === "loading" ? `Loading ${year}...` : null,
      failure: failureOf(read),
      months:
        read?.state === "shown"
          ? read.view.months.map((month) => ({
              key: month.key,
              name: withoutYear(month.name),
              note: monthNote(month),
              open: opened?.key === month.key ? FINISHED_WORDS.changing : null,
            }))
          : [],
    },
  };
}

function failureOf(read: YearRead | undefined): ReadFailure | null {
  if (read === undefined || read.state === "loading" || read.failure === null) return null;
  if (read.state === "failed") return read.failure;
  const { message, ...more } = read.failure;
  return { ...more, message: `${message} This page shows what was read on ${read.view.readOn}.` };
}

const linesIn = (n: number): string => (n === 0 ? "No bank lines" : `${n} bank ${n === 1 ? "line" : "lines"}`);

function monthNote({ lines }: FinishedMonth): string {
  const { without } = receiptsIn(lines);
  return without === 0 ? linesIn(lines.length) : `${linesIn(lines.length)}, ${without} with no receipt`;
}

function receiptsIn(lines: readonly FinishedLine[]): { have: number; needNone: number; without: number } {
  const count = (...kinds: LineReceipt["kind"][]) => lines.filter((l) => kinds.includes(l.receipt.kind)).length;
  return { have: count("file", "other"), needNone: count("not-needed"), without: count("none") };
}

export interface FinishedRow {
  key: string;
  date: string;
  name: string;
  tag: string;
  amount: string;
  category: string;
  /** `link`: the receipt in Google Drive. */
  receipt: { text: string; link: string | null };
  /**
   * While the month is open for changes, what the line opens to: the form for this key, or why it has none. `file`: how a
   * receipt gets on it, for a line with none.
   */
  opens: { line: string; file: string | null } | { notSet: string } | null;
}

export interface FinishedMonthPage {
  title: string;
  lede: string | null;
  loading: string | null;
  failure: ReadFailure | null;
  /** Null until the year is read. */
  month: { big: string; rest: string; counts: string; rows: FinishedRow[] } | null;
}

/** A month's page: all its lines at once, in the sheet's order, since the question that brings somebody here has a date. */
export function finishedMonthPage(
  { year, finishedOn, canOpen, cantOpen, opened }: FinishedYear,
  asked: string,
  read: YearRead | undefined,
): FinishedMonthPage {
  const page = { title: String(year), lede: null, loading: null, failure: failureOf(read), month: null };
  if (read === undefined || read.state === "loading") return { ...page, loading: `Loading ${year}...` };
  if (read.state === "failed") return page;
  const { view } = read;
  const lede = `Bank lines on the ${view.sheet}, read on ${view.readOn}.`;
  // Two tabs can read as one month, and the page then has the lines of both.
  const months = view.months.filter((m) => m.key === asked);
  const [month] = months;
  if (month === undefined) {
    const message = `The ${view.sheet} for ${year} has no tab for this month.`;
    return { ...page, lede, failure: page.failure ?? { message } };
  }
  const lines = months.flatMap((m) => m.lines);
  const isChanging = opened?.key === asked;
  const finished = `${year} was finished on ${finishedOn}.`;
  const reading = canOpen
    ? "You can read this month. To change something in it, open it first."
    : cantOpen
      ? `You can read this month. ${cantOpen}`
      : "You can read this month, but nothing in it can be changed.";
  return {
    ...page,
    title: month.name,
    lede,
    month: {
      big: isChanging ? "Open for Changes" : "Finished",
      rest: isChanging
        ? [openedWords(opened), `The rest of ${year} stays finished.`].filter(Boolean).join(" ")
        : `${finished} ${reading}`,
      counts: countsOf(lines),
      rows: lines.map((line, i) => ({
        key: line.key ?? `line ${i}`,
        date: line.date,
        name: line.vendor === "" ? "No vendor" : line.vendor,
        tag: line.tag,
        amount: line.amount,
        category: line.category,
        receipt: receiptOf(line.receipt),
        opens: isChanging ? opensTo(line) : null,
      })),
    },
  };
}

const opensTo = ({ key, receipt }: FinishedLine): FinishedRow["opens"] =>
  key === null ? { notSet: NOT_NAMED } : { line: key, file: receipt.kind === "none" ? FILE_IT : null };

/** "12 bank lines: 9 have a receipt, 2 need none and 1 has none." */
function countsOf(lines: readonly FinishedLine[]): string {
  if (lines.length === 0) return "No bank lines.";
  const { have, needNone, without } = receiptsIn(lines);
  const parts = [
    ...(have > 0 ? [`${have} ${have === 1 ? "has" : "have"} a receipt`] : []),
    ...(needNone > 0 ? [`${needNone} ${needNone === 1 ? "needs" : "need"} none`] : []),
    ...(without > 0 ? [`${without} ${without === 1 ? "has" : "have"} none`] : []),
  ];
  const listed = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)!}`;
  return `${linesIn(lines.length)}: ${listed}.`;
}

function receiptOf(receipt: LineReceipt): FinishedRow["receipt"] {
  switch (receipt.kind) {
    case "file":
      return { text: FINISHED_WORDS.openReceipt, link: `https://drive.google.com/file/d/${receipt.fileId}/view` };
    case "other":
      return { text: "Not a Drive file", link: null };
    case "not-needed":
      return { text: "Not needed", link: null };
    case "none":
      return { text: "No receipt", link: null };
  }
}
