// What the months screens decide apart from the month's own page (month-view.ts), pure: which month the address asks for,
// when the months are read again, what a failed read leaves on the screen, each month's row, the sidebar's count and the
// items in no month. The server works out everything else. No DOM types here, so the tests run it on Node.

import type { MonthLine, MonthsView, MonthState } from "../api";
import { itemKey, type SlipView, slipView } from "./item-view";

export interface ReadFailure {
  message: string;
  problemId?: string;
}

/** The one read of GET /api/months that the list, a month's page and the sidebar's count share. */
export type MonthsRead =
  | { state: "loading" }
  /** `failure`: why the newest read failed, so that `view` is from one before it. */
  | { state: "shown"; view: MonthsView; failure: ReadFailure | null }
  | { state: "failed"; failure: ReadFailure };

/** A read that failed keeps what was read before it. */
export function afterFailure(read: MonthsRead, failure: ReadFailure): MonthsRead {
  return read.state === "shown" ? { ...read, failure } : { state: "failed", failure };
}

/** What a failed read says, and how old what is still shown is; null when the newest read went well. */
export function failureWords(read: MonthsRead): string | null {
  if (read.state === "loading" || read.failure === null) return null;
  const { message } = read.failure;
  return read.state === "failed" ? message : `${message} This page shows what was read on ${read.view.readOn}.`;
}

/** The window coming back into focus reads the months again, at most this often. */
export const FOCUS_READ_EVERY_MS = 30_000;

/** The month the address asks for, `?month=2026-10`, whether the sheet has it or not; null for the list of months. */
export function askedMonth(search: string): string | null {
  return new URLSearchParams(search).get("month") || null;
}

/** The address that opens a month, or "/" for the list of months. */
export function monthAddress(key: string | null): string {
  return key === null ? "/" : `?month=${key}`;
}

/** Whether a focus reads again: when the last read started at least FOCUS_READ_EVERY_MS ago, or there was none. */
export function readOnFocus(lastReadAt: number | null, now: number): boolean {
  return lastReadAt === null || now - lastReadAt >= FOCUS_READ_EVERY_MS;
}

export interface MonthRowView {
  /** `tint` is null for a state that isn't one of a month's three. */
  state: { label: string; tint: MonthState | null };
  notes: string[];
}

/**
 * A month in the list. One with nothing open isn't known to be done while its items couldn't be read. Its counts are bank
 * lines, so a note says what else needs the admin there, before the month is done.
 */
export function monthRow({ items }: MonthsView, { key, state, stateLabel, needsYou, notes }: MonthLine): MonthRowView {
  const { apart } = items.months.find((m) => m.month === key)!;
  const more = items.open.filter(
    (i) => i.month?.key === key && i.line === null && i.state === "needs-you" && !apart.includes(i.id ?? ""),
  ).length;
  const what = `${needsYou > 0 ? "more " : ""}${more === 1 ? "item needs" : "items need"} you, on no bank line.`;
  return {
    state: state === "done" && items.unread ? { label: "Not Known", tint: null } : { label: stateLabel, tint: state },
    notes: more === 0 ? notes : [...notes, `${more} ${what}`],
  };
}

/**
 * How many items need the admin, beside Months in the sidebar; null when there are none, or nothing was read. When some
 * items couldn't be read the count is short, and says so.
 */
export function sidebarCount(read: MonthsRead): { shown: string; said: string } | null {
  if (read.state !== "shown") return null;
  const { needsYou, unread } = read.view.items;
  if (needsYou === 0) {
    return unread ? { shown: "-", said: "Some items couldn't be read, so it isn't known how many need you." } : null;
  }
  const items = needsYou === 1 ? "1 item needs you" : `${needsYou} items need you`;
  if (!unread) return { shown: String(needsYou), said: items };
  return { shown: `${needsYou}+`, said: `At least ${items}. Some items couldn't be read.` };
}

export interface NoMonthView {
  says: string;
  slips: SlipView[];
}

/** The items in no month, under the server's sentence about them; null when there are none. */
export function noMonthView({ items }: MonthsView, open: string | null): NoMonthView | null {
  if (items.noMonth === null) return null;
  const slips = items.open.flatMap((item, i) => {
    const key = itemKey(item, i);
    return item.month === null ? [slipView(item, { key, open: key === open, lineName: () => null })] : [];
  });
  return { says: items.noMonth, slips };
}

/** The IDs of the items in no month that are open: one at most. */
export function noMonthOpened(view: NoMonthView | null): string[] {
  return view?.slips.flatMap((s) => (s.open ? (s.id ?? []) : [])) ?? [];
}

/** A press on a slip opens it, and closes the one that was open: that one's result goes with it. */
export function pressNoMonth(view: NoMonthView | null, key: string): { open: string | null; closed: string[] } {
  const wasOpen = view?.slips.some((s) => s.key === key && s.open) === true;
  return { open: wasOpen ? null : key, closed: noMonthOpened(view) };
}
