// FROZEN. The oracle for #88 (plan §3.1, §5): copies, statement for statement, of the money, naming, name-reading
// and manifest-checking code as it stood on `main` before the program was
// threaded through the tools. Never edit this file: the #88 tests prove the program-aware code still equals it for
// the current program (€1,234.56). Only the imports, Prettier's line breaks and the example values differ: money comes from the copy
// below, not src/shared/money, and dates and month tabs from src/shared, which #88 doesn't change. The name
// pattern's amount part is exported as AMOUNT; it was a private constant.
//
// Sources: src/shared/money.ts, src/tools/amazon-receipts/naming.ts (receiptBaseName, mdrBaseName,
// sharedInvoiceBaseName), src/tools/duplicate-scan/names.ts (parseReceiptName and its pattern),
// src/tools/receipts-inbox/manifest.ts (validateManifest, checkLinks, asObject).

import { type CalendarDate, compareDates, formatDate, tryParseDate } from "../../src/shared/dates";
import { parseMonthTab } from "../../src/shared/tabs";
import type { Manifest, ManifestEntry, RawReading } from "../../src/tools/receipts-inbox/manifest";

// ---- src/shared/money.ts ----

const GROUPED = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/;
const PLAIN = /^\d+(?:\.\d{1,2})?$/;

/** Parses a sheet amount into cents. Returns null if the text is not a valid amount. */
export function tryParseMoney(input: string | number): number | null {
  if (typeof input === "number") {
    return Number.isFinite(input) ? Math.round(input * 100) : null;
  }

  let s = input.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1).trim();

  // Accept the minus before or after the euro sign: "-€20.00", "€-20.00", "-20.00".
  let negative = false;
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }
  if (s.startsWith("€")) s = s.slice(1).trim();
  if (!negative && s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }

  if (!GROUPED.test(s) && !PLAIN.test(s)) return null;

  const [whole = "0", fraction = ""] = s.replaceAll(",", "").split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return negative ? -cents : cents;
}

/**
 * Money in, which the sheet shows as "+€30.00" (number format "+€"#,##0.00): the cents of the number the
 * cell holds. Null when the text does not start with "+" or the cell holds no number.
 */
export function moneyInCents(text: string, numberValue: number | null): number | null {
  return text.trim().startsWith("+") && numberValue !== null ? tryParseMoney(numberValue) : null;
}

/** Parses a sheet amount into cents. Throws on invalid input. */
export function parseMoney(input: string | number): number {
  const cents = tryParseMoney(input);
  if (cents === null) throw new Error(`Not a valid amount: ${JSON.stringify(input)}`);
  return cents;
}

/** Formats cents in the sheet style: 123456 → "€1,234.56", -2000 → "-€20.00". */
export function formatMoney(cents: number): string {
  if (!Number.isInteger(cents)) throw new Error(`Cents must be an integer, got ${cents}`);
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (abs % 100).toString().padStart(2, "0");
  return `${cents < 0 ? "-" : ""}€${whole}.${fraction}`;
}

// ---- src/tools/amazon-receipts/naming.ts ----

/**
 * "Amazon_€20.00_15.06.2026.pdf". The amount is always positive: refunds too. A `marker` goes in brackets
 * before ".pdf" ("… (combined 3).pdf"); it is not a "(n)" suffix, so resolveNames leaves it alone.
 */
export function receiptBaseName(vendor: string, amountCents: number, date: CalendarDate, marker?: string): string {
  if (vendor === "" || vendor.includes("/") || vendor.includes("_")) {
    throw new Error(`Not a valid vendor name: ${JSON.stringify(vendor)}`);
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error(`Receipt amount must be a positive whole number of cents, got ${amountCents}`);
  }
  if (marker !== undefined && (marker === "" || /[/)]/.test(marker))) {
    throw new Error(`Not a valid name marker: ${JSON.stringify(marker)}`);
  }
  return `${vendor}_${formatMoney(amountCents)}_${formatDate(date)}${marker === undefined ? "" : ` (${marker})`}.pdf`;
}

/**
 * A Missing Receipt Form the program filled in for a row with no receipt: "Kaufmuster_€38.27_17.03.2026_MDR.pdf".
 * The "_MDR" tag is part of the base name, so a "(n)" suffix goes after it.
 */
export function mdrBaseName(vendor: string, amountCents: number, date: CalendarDate): string {
  return `${receiptBaseName(vendor, amountCents, date).slice(0, -".pdf".length)}_MDR.pdf`;
}

/** One invoice for several charges: the invoice total and the earliest linked bank date. */
export function sharedInvoiceBaseName(
  vendor: string,
  invoiceTotalCents: number,
  linkedBankDates: readonly CalendarDate[],
  marker?: string,
): string {
  const earliest = linkedBankDates.reduce<CalendarDate | null>(
    (best, date) => (best === null || compareDates(date, best) < 0 ? date : best),
    null,
  );
  if (earliest === null) throw new Error("A shared invoice needs at least one linked bank date");
  return receiptBaseName(vendor, invoiceTotalCents, earliest, marker);
}

// ---- src/tools/duplicate-scan/names.ts ----

/** The amount part of a receipt name's pattern. */
export const AMOUNT = String.raw`€\s*[\d,]*\d(?:\.\d{1,2})?`;
const NAME = new RegExp(String.raw`^(.+)_\s*(${AMOUNT}(?:\s*\+\s*${AMOUNT})*)_(\d{2})\.(\d{2})\.(\d{4})`);

export interface ParsedName {
  vendor: string;
  amountCents: number;
  date: CalendarDate;
}

/** The vendor, amount (summed over "+" parts) and date in a receipt file name, or null. */
export function parseReceiptName(name: string): ParsedName | null {
  const m = NAME.exec(name.trim());
  if (!m) return null;

  let total = 0;
  for (const part of m[2]!.split("+")) {
    const cents = tryParseMoney(part.replace(/\s+/g, ""));
    if (cents === null) return null;
    total += cents;
  }

  // "09.18.2026": the second part cannot be a month, so the first is.
  const [a, b, year] = [m[3]!, m[4]!, m[5]!];
  const swap = Number(a) <= 12 && Number(b) > 12;
  const date = tryParseDate(swap ? `${b}.${a}.${year}` : `${a}.${b}.${year}`);
  return date === null ? null : { vendor: m[1]!, amountCents: total, date };
}

// ---- src/tools/receipts-inbox/manifest.ts ----

/** Checks the shapes and throws naming the entry and the field. */
export function validateManifest(json: unknown): Manifest {
  const root = asObject(json, "manifest");
  if (!Array.isArray(root.entries)) throw new Error('manifest: "entries" must be an array');

  const seen = new Set<string>();
  const entries = root.entries.map((raw, i): ManifestEntry => {
    const o = asObject(raw, `entries[${i}]`);
    const where = `Manifest entry ${typeof o.driveName === "string" && o.driveName !== "" ? JSON.stringify(o.driveName) : `entries[${i}]`}`;
    const fail = (field: string, why: string): never => {
      throw new Error(`${where}: ${field} ${why}`);
    };
    const str = (v: unknown, field: string): string =>
      typeof v === "string" && v.trim() !== "" ? v : fail(field, "must be a non-empty string");

    const fileId = str(o.fileId, "fileId");
    if (seen.has(fileId)) fail("fileId", `${JSON.stringify(fileId)} appears twice`);
    seen.add(fileId);
    const entry: ManifestEntry = {
      fileId,
      driveName: str(o.driveName, "driveName"),
      md5: str(o.md5, "md5"),
      localPath: str(o.localPath, "localPath"),
      status: o.status === "new" || o.status === "filed" ? o.status : fail("status", 'must be "new" or "filed"'),
      read: null,
    };

    if (o.read !== null && o.read !== undefined) {
      const r = asObject(o.read, `${where}: read`);
      if ("unreadable" in r) {
        entry.read = { unreadable: str(r.unreadable, "read.unreadable") };
      } else {
        const vendor = str(r.vendor, "read.vendor");
        if (vendor.includes("/") || vendor.includes("_"))
          fail("read.vendor", `${JSON.stringify(vendor)} must not contain "/" or "_"`);
        const amount = str(r.amount, "read.amount");
        const cents = tryParseMoney(amount);
        if (cents === null || cents <= 0 || !amount.includes("€"))
          fail("read.amount", `${JSON.stringify(amount)} must be a positive amount like €25.00`);
        const date = str(r.date, "read.date");
        if (tryParseDate(date) === null)
          fail("read.date", `${JSON.stringify(date)} must be a real date like 07.06.2026`);
        if (r.kind !== "receipt" && r.kind !== "invoice") fail("read.kind", 'must be "receipt" or "invoice"');
        if (r.paidBy !== "card" && r.paidBy !== "cash" && r.paidBy !== "transfer")
          fail("read.paidBy", 'must be "card", "cash" or "transfer"');
        if (r.note !== undefined && typeof r.note !== "string") fail("read.note", "must be a string");
        if (r.card !== undefined && (typeof r.card !== "string" || !/^\d{4}$/.test(r.card)))
          fail("read.card", 'must be the card\'s last four digits, like "4321"');
        entry.read = {
          vendor,
          amount,
          date,
          kind: r.kind as RawReading["kind"],
          paidBy: r.paidBy as RawReading["paidBy"],
          ...(r.note !== undefined ? { note: r.note as string } : {}),
          ...(r.card !== undefined ? { card: r.card as string } : {}),
        };
      }
    }

    if (o.target !== undefined) {
      const t = asObject(o.target, `${where}: target`);
      const tab = str(t.tab, "target.tab");
      if (parseMonthTab(tab) === null)
        fail("target.tab", `${JSON.stringify(tab)} is not a month tab like "(6) June 2026"`);
      if (typeof t.row !== "number" || !Number.isInteger(t.row) || t.row < 1)
        fail("target.row", "must be a row number as the sheet shows it");
      entry.target = { tab, row: t.row as number };
    }

    if (o.parts !== undefined) {
      if (!Array.isArray(o.parts) || o.parts.length === 0) fail("parts", "must be a list of Drive names");
      entry.parts = (o.parts as unknown[]).map((p, j) => str(p, `parts[${j}]`));
    }
    if (o.duplicateOf !== undefined) entry.duplicateOf = str(o.duplicateOf, "duplicateOf");
    if (o.mdr !== undefined) {
      if (o.mdr !== true) fail("mdr", "must be true or left out");
      entry.mdr = true;
    }
    if (o.source !== undefined) {
      const s = asObject(o.source, `${where}: source`);
      if (typeof s.part !== "number" || !Number.isInteger(s.part) || s.part < 1)
        fail("source.part", "must be a document number from 1");
      entry.source = { gmailMessageId: str(s.gmailMessageId, "source.gmailMessageId"), part: s.part as number };
    }

    if (o.filed !== undefined) {
      const f = asObject(o.filed, `${where}: filed`);
      if (typeof f.row !== "number" || !Number.isInteger(f.row) || f.row < 1) fail("filed.row", "must be a row number");
      entry.filed = { tab: str(f.tab, "filed.tab"), row: f.row as number, name: str(f.name, "filed.name") };
      if (f.merged !== undefined) {
        const m = asObject(f.merged, `${where}: filed.merged`);
        entry.filed.merged = { fileId: str(m.fileId, "filed.merged.fileId"), name: str(m.name, "filed.merged.name") };
      }
    }
    if (entry.status === "filed" && !entry.filed) fail("filed", 'is required when status is "filed"');
    if (o.discarded !== undefined) {
      entry.discarded = str(o.discarded, "discarded");
      if (entry.status === "filed" || entry.filed) fail("discarded", "cannot be set on a filed scan");
      if (entry.duplicateOf !== undefined) fail("discarded", "cannot be set together with duplicateOf");
      if (entry.parts) fail("discarded", "cannot be set on a scan that has parts");
    }
    if (o.onSheet !== undefined) {
      const s = asObject(o.onSheet, `${where}: onSheet`);
      if (typeof s.row !== "number" || !Number.isInteger(s.row) || s.row < 1)
        fail("onSheet.row", "must be a row number as the sheet shows it");
      entry.onSheet = { tab: str(s.tab, "onSheet.tab"), row: s.row as number };
      if (entry.status === "filed" || entry.filed) fail("onSheet", "cannot be set on a filed scan");
      if (entry.discarded !== undefined || entry.duplicateOf !== undefined)
        fail("onSheet", "cannot be set together with discarded or duplicateOf");
    }
    if (o.personalCard !== undefined) {
      if (typeof o.personalCard !== "string" || !/^\d{4}$/.test(o.personalCard))
        fail("personalCard", 'must be the card\'s last four digits, like "1111"');
      entry.personalCard = o.personalCard as string;
      if (entry.status === "filed" || entry.filed) fail("personalCard", "cannot be set on a filed scan");
      if (entry.onSheet || entry.discarded !== undefined || entry.duplicateOf !== undefined)
        fail("personalCard", "cannot be set together with onSheet, discarded or duplicateOf");
    }
    return entry;
  });

  checkLinks(entries);
  return { entries };
}

/** The parts and duplicate links: each names one other scan, a scan is in one group, no chains. */
function checkLinks(entries: readonly ManifestEntry[]): void {
  const byName = new Map<string, ManifestEntry[]>();
  for (const e of entries) byName.set(e.driveName, [...(byName.get(e.driveName) ?? []), e]);
  const linked = (e: ManifestEntry, field: string, name: string): ManifestEntry => {
    const fail = (why: string): never => {
      throw new Error(`Manifest entry ${JSON.stringify(e.driveName)}: ${field} ${why}`);
    };
    if (name === e.driveName) fail("names the scan itself");
    const found = byName.get(name) ?? [];
    if (found.length === 0) fail(`${JSON.stringify(name)} names no scan in the manifest`);
    if (found.length > 1) fail(`${JSON.stringify(name)} names ${found.length} scans`);
    return found[0]!;
  };

  const partOf = new Map<ManifestEntry, ManifestEntry>();
  for (const e of entries) {
    for (const name of e.parts ?? []) {
      const part = linked(e, "parts", name);
      const owner = partOf.get(part);
      if (owner)
        throw new Error(
          `Manifest entry ${JSON.stringify(e.driveName)}: parts ${JSON.stringify(name)} is already a part of ${JSON.stringify(owner.driveName)}`,
        );
      partOf.set(part, e);
    }
  }
  for (const e of entries) {
    const owner = partOf.get(e);
    if (owner && e.parts)
      throw new Error(
        `Manifest entry ${JSON.stringify(e.driveName)}: parts must go on ${JSON.stringify(owner.driveName)}: this scan is itself a part of it`,
      );
    if (e.duplicateOf === undefined) continue;
    if (owner)
      throw new Error(
        `Manifest entry ${JSON.stringify(e.driveName)}: duplicateOf cannot be set: this scan is a part of ${JSON.stringify(owner.driveName)}`,
      );
    const kept = linked(e, "duplicateOf", e.duplicateOf);
    if (kept.duplicateOf !== undefined)
      throw new Error(
        `Manifest entry ${JSON.stringify(e.driveName)}: duplicateOf ${JSON.stringify(kept.driveName)} is a duplicate itself`,
      );
    const keptOwner = partOf.get(kept);
    if (keptOwner)
      throw new Error(
        `Manifest entry ${JSON.stringify(e.driveName)}: duplicateOf ${JSON.stringify(kept.driveName)} is a part of ${JSON.stringify(keptOwner.driveName)}`,
      );
  }
}

function asObject(v: unknown, where: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${where}: expected an object`);
  return v as Record<string, unknown>;
}
