// What an Amazon proposal's item stores: a group of charges, every invoice their orders list, and the options that add
// up. Each charge's item holds the whole group. Pure.
//
// The tool spreadsheet stores this, so a change to it needs a new version. It is for the registry of kinds, which loads
// before the tools do, so nothing here imports the registry or a tool.
//
// It has no row number, no payment method and no file path. Whether a charge has its receipt isn't here either: the
// finance sheet says that, and it changes without the group changing.

import { formatDate, tryParseDate } from "../dates";
import type { HoldsCodec } from "./holds";

export interface AmazonProposal {
  /** In the order of their bank lines. */
  charges: ProposedCharge[];
  /** In ID order, the ones on no charge and the unreadable ones too. */
  invoices: ProposedInvoice[];
  options: ProposedOption[];
}

export interface ProposedCharge {
  /** Amazon's date, `DD.MM.YYYY`. */
  date: string;
  /** Above zero, and the bank line's amount too. */
  cents: number;
  orders: string[];
  /** The bank line when the item was made, as the item's own key names one; null when it couldn't be named. */
  line: { tab: string; date: string; place: number } | null;
}

export interface ProposedInvoice {
  /** The run's own ID for the document: 16 characters of hex. */
  id: string;
  /** Every order it was read under. */
  orders: string[];
  /** Null when its total can't be read: it is in no option. */
  cents: number | null;
  /** Null when they can't be read, and "left out" when the group's items are too many for a cell. */
  items: ProposedItems | "left out" | null;
}

export interface ProposedItems {
  /** Each as the invoice has it, before the discount. */
  lines: { name: string; quantity: number; cents: number }[];
  discount: number;
}

/** Invoices are named by their place, from 0, in the proposal's list. */
export interface ProposedOption {
  /** For each charge, in the charges' order, its invoices. One invoice can be for several charges that share it. */
  sets: number[][];
  /** The readable invoices on no charge. */
  left: number[];
}

/** The most characters to store: a Google Sheets cell takes 50,000, and the rest is for what a later version adds. */
export const MAX_HOLDS_CHARS = 45_000;

/** The most options the rule proposes (sum-proposals.ts, which nothing here may import). More needs a new version. */
const MOST_OPTIONS = 5;

const DOCUMENT_ID = /^[0-9a-f]{16}$/;
const ORDER_ID = /^[0-9A-Z]{3}-\d{7}-\d{7}$/;

export const AMAZON_PROPOSAL: HoldsCodec<AmazonProposal> = {
  version: 1,
  // The run's own ID, kept whole as Google's are: it often has eight digits in a row. What `read` lets through can be
  // nothing else.
  googleIds: ["id"],
  read(data) {
    const charges = listOf(data.charges, readCharge);
    const invoices = listOf(data.invoices, readInvoice);
    if (!charges?.length || !invoices?.length) return null;
    if (new Set(invoices.map((i) => i.id)).size !== invoices.length) return null;
    const orders = new Set(charges.flatMap((c) => c.orders));
    if (!invoices.every((i) => i.orders.every((order) => orders.has(order)))) return null;
    const options = listOf(data.options, (option) => readOption(option, charges, invoices));
    return options?.length && options.length <= MOST_OPTIONS ? { charges, invoices, options } : null;
  },
};

function readCharge(value: unknown): ProposedCharge | null {
  const { date, cents, orders: listed, line: at } = fieldsOf(value);
  const orders = readOrders(listed);
  const line = at === null ? null : readLine(at);
  if (!isDate(date) || !isCents(cents) || cents <= 0 || orders === null || line === undefined) return null;
  return { date, cents, orders, line };
}

/** Undefined when it isn't a bank line. */
function readLine(value: unknown): NonNullable<ProposedCharge["line"]> | undefined {
  const { tab, date, place } = fieldsOf(value);
  if (typeof tab !== "string" || tab.trim() === "" || !isDate(date) || !isCents(place) || place < 1) return undefined;
  return { tab, date, place };
}

function readInvoice(value: unknown): ProposedInvoice | null {
  const { id, orders: listed, cents, items: read } = fieldsOf(value);
  const orders = readOrders(listed);
  const items = read === null || read === "left out" ? read : readItems(read);
  if (typeof id !== "string" || !DOCUMENT_ID.test(id) || orders === null || items === undefined) return null;
  if (cents !== null && !isCents(cents)) return null;
  return { id, orders, cents, items };
}

/** Undefined when they aren't items. */
function readItems(value: unknown): ProposedItems | undefined {
  const { lines: listed, discount } = fieldsOf(value);
  const lines = listOf(listed, (line) => {
    const { name, quantity, cents } = fieldsOf(line);
    return typeof name === "string" && isCents(quantity) && isCents(cents) ? { name, quantity, cents } : null;
  });
  return lines === null || !isCents(discount) ? undefined : { lines, discount };
}

/** An option has a set for every charge, and has each readable invoice either on a charge or left, never both. */
function readOption(
  value: unknown,
  charges: readonly ProposedCharge[],
  invoices: readonly ProposedInvoice[],
): ProposedOption | null {
  const { sets: chosen, left: over } = fieldsOf(value);
  const places = (list: unknown): number[] | null =>
    listOf(list, (at) => (typeof at === "number" && (invoices[at]?.cents ?? null) !== null ? at : null));
  const sets = listOf(chosen, (set) => {
    const read = places(set);
    return read?.length && isOnce(read) ? read : null;
  });
  const left = places(over);
  if (sets?.length !== charges.length || left === null) return null;
  const all = [...new Set(sets.flat()), ...left];
  const readable = invoices.filter((i) => i.cents !== null).length;
  if (!isOnce(all) || all.length !== readable) return null;
  return charges.every((charge, c) => addsUp(charge, sets[c]!, sets, charges, invoices)) ? { sets, left } : null;
}

/** The charge's invoices are its own orders', and come to it; or it shares one, which comes to all the charges on it. */
function addsUp(
  charge: ProposedCharge,
  set: readonly number[],
  sets: readonly (readonly number[])[],
  charges: readonly ProposedCharge[],
  invoices: readonly ProposedInvoice[],
): boolean {
  if (!set.every((at) => invoices[at]!.orders.some((order) => charge.orders.includes(order)))) return false;
  const sharing = charges.filter((_, c) => sets[c]!.some((at) => set.includes(at)));
  if (sharing.length > 1 && set.length > 1) return false;
  return sumOf(set.map((at) => invoices[at]!.cents!)) === sumOf(sharing.map((c) => c.cents));
}

function readOrders(value: unknown): string[] | null {
  const orders = listOf(value, (order) => (typeof order === "string" && ORDER_ID.test(order) ? order : null));
  return orders?.length && new Set(orders).size === orders.length ? orders : null;
}

function sumOf(cents: readonly number[]): number {
  return cents.reduce((sum, c) => sum + c, 0);
}

/** The list with each entry read; null when it isn't a list or an entry can't be read. */
function listOf<T>(value: unknown, read: (entry: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const entries: T[] = [];
  for (const entry of value) {
    const one = read(entry);
    if (one === null) return null;
    entries.push(one);
  }
  return entries;
}

function fieldsOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function isOnce(places: readonly number[]): boolean {
  return new Set(places).size === places.length;
}

/** A whole number, never below zero, as every amount, quantity and place is. */
function isCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isDate(value: unknown): value is string {
  const date = typeof value === "string" ? tryParseDate(value) : null;
  return date !== null && formatDate(date) === value;
}
