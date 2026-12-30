// A month's page with its closed items, pure: which items and bank lines are open anywhere on it, and which of their
// clicks' results go when the admin presses something. A result goes with its item or line when the admin closes that, and
// not when it leaves its place by itself. No DOM types here, so the tests run it on Node.

import type { MonthsView } from "../api";
import { type ClosedRead, type ClosedView, closedOpened, closedView } from "./closed-view";
import {
  linesOpenOn,
  monthPage,
  type MonthPageView,
  openedOn,
  type PageAction,
  pageReducer,
  type PageState,
} from "./month-view";

/** What the page is made from, beside what is open on it. */
export interface MonthReads {
  view: MonthsView;
  /** The month the address asks for. */
  asked: string;
  closed: ClosedRead;
}

export interface MonthScreen {
  page: MonthPageView | { noTab: string };
  closed: ClosedView;
  /** The IDs of the items that are open, closed ones too. */
  opened: string[];
  /** The keys of the bank lines that are open. */
  lines: string[];
}

export function monthScreen({ view, asked, closed: read }: MonthReads, state: PageState): MonthScreen {
  const page = monthPage(view, asked, state);
  const closed = closedView(read, state.closed, view.items.open);
  if ("noTab" in page) return { page, closed, opened: [], lines: [] };
  return { page, closed, opened: [...openedOn(page), ...closedOpened(closed)], lines: linesOpenOn(page) };
}

/** The items a press closes, by ID, and the bank lines, by key. */
export function closedBy(
  reads: MonthReads,
  state: PageState,
  action: PageAction,
): Pick<MonthScreen, "opened" | "lines"> {
  const [before, after] = [monthScreen(reads, state), monthScreen(reads, pageReducer(state, action))];
  return {
    opened: before.opened.filter((id) => !after.opened.includes(id)),
    lines: before.lines.filter((key) => !after.lines.includes(key)),
  };
}
