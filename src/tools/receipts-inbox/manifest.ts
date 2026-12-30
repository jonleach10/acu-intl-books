// The receipts-inbox manifest (downloads/receipts-inbox/manifest.json): one entry per scan in the Drive
// inbox. `pull` adds entries; Claude fills `read` by hand; `file` marks them filed. Validation names the
// entry (by its Drive name) and the field, because a person edits this file.

import { type CalendarDate, tryParseDate } from "../../shared/dates";
import { tryParseMoney } from "../../shared/money";
import { parseMonthTab } from "../../shared/tabs";

export interface RawReading {
  vendor: string;
  amount: string; // "€25.00"
  date: string; // "DD.MM.YYYY"
  kind: "receipt" | "invoice";
  paidBy: "card" | "cash" | "transfer";
  note?: string;
  /** The last four digits of the card that paid, when the document shows it. */
  card?: string;
}

export interface ManifestEntry {
  fileId: string;
  driveName: string;
  md5: string;
  localPath: string;
  status: "new" | "filed";
  read: null | RawReading | { unreadable: string };
  /** A row named by a person, as shown on the sheet (1-based). */
  target?: { tab: string; row: number };
  /** The other scans of one payment, by Drive name, in page order: filed with this one and combined. */
  parts?: string[];
  /** The Drive name of the scan kept instead: this one is left out. */
  duplicateOf?: string;
  /** Why the scan is not for the sheet: it is left out and never filed. `label-email` counts it as decided. */
  discarded?: string;
  /**
   * The row (1-based) whose receipt was already there when `file` matched this scan to it: a copy, moved to
   * Duplicates and never filed. `label-email` counts it as filed.
   */
  onSheet?: { tab: string; row: number };
  /** Paid with this personal card: moved to the Personal cards folder and never filed. `label-email` counts it as decided. */
  personalCard?: string;
  /**
   * A Missing Receipt Form made by `record`: `file` keeps its "_MDR" name and adds "Missing Receipt Form"
   * to the row's Details, after any text already there.
   */
  mdr?: true;
  /** Set when `pull-email` made the file: the Gmail message and its document (1-based). */
  source?: { gmailMessageId: string; part: number };
  /** `name` is this scan's own file name; `merged` is the combined file the chip points at. */
  filed?: { tab: string; row: number; name: string; merged?: { fileId: string; name: string } };
  /** Never in the manifest file: only the app's step has it. On a new scan that a run left on a row. */
  left?: LeftOnRow;
}

/** The row (1-based) a run put a receipt on without moving its scan, with the date and the amount the row showed. */
export interface LeftOnRow {
  tab: string;
  row: number;
  date: string;
  amount: string;
  /** On a group's main scan: the combined file the run put on the row. */
  merged?: { fileId: string; name: string };
}

export interface Manifest {
  entries: ManifestEntry[];
}

/** A reading with its amount and date parsed. */
export interface Reading {
  vendor: string;
  amountCents: number;
  date: CalendarDate;
  kind: "receipt" | "invoice";
  paidBy: "card" | "cash" | "transfer";
  note: string | null;
  card: string | null;
}

/** A Drive file found in the inbox and downloaded by `pull`. */
export interface PulledFile {
  fileId: string;
  driveName: string;
  md5: string;
  localPath: string;
}

/** The parsed reading, or null when the entry is unread or unreadable. Call on validated entries. */
export function readingOf(entry: Pick<ManifestEntry, "read">): Reading | null {
  const r = entry.read;
  if (r === null || "unreadable" in r) return null;
  return {
    vendor: r.vendor,
    amountCents: tryParseMoney(r.amount)!,
    date: tryParseDate(r.date)!,
    kind: r.kind,
    paidBy: r.paidBy,
    note: r.note ?? null,
    card: r.card ?? null,
  };
}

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
    const str = (v: unknown, field: string): string => (typeof v === "string" && v.trim() !== "" ? v : fail(field, "must be a non-empty string"));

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
        if (vendor.includes("/") || vendor.includes("_")) fail("read.vendor", `${JSON.stringify(vendor)} must not contain "/" or "_"`);
        const amount = str(r.amount, "read.amount");
        const cents = tryParseMoney(amount);
        if (cents === null || cents <= 0 || !amount.includes("€")) fail("read.amount", `${JSON.stringify(amount)} must be a positive amount like €25.00`);
        const date = str(r.date, "read.date");
        if (tryParseDate(date) === null) fail("read.date", `${JSON.stringify(date)} must be a real date like 07.06.2026`);
        if (r.kind !== "receipt" && r.kind !== "invoice") fail("read.kind", 'must be "receipt" or "invoice"');
        if (r.paidBy !== "card" && r.paidBy !== "cash" && r.paidBy !== "transfer") fail("read.paidBy", 'must be "card", "cash" or "transfer"');
        if (r.note !== undefined && typeof r.note !== "string") fail("read.note", "must be a string");
        if (r.card !== undefined && (typeof r.card !== "string" || !/^\d{4}$/.test(r.card))) fail("read.card", "must be the card's last four digits, like \"4321\"");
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
      if (parseMonthTab(tab) === null) fail("target.tab", `${JSON.stringify(tab)} is not a month tab like "(6) June 2026"`);
      if (typeof t.row !== "number" || !Number.isInteger(t.row) || t.row < 1) fail("target.row", "must be a row number as the sheet shows it");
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
      if (typeof s.part !== "number" || !Number.isInteger(s.part) || s.part < 1) fail("source.part", "must be a document number from 1");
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
      if (typeof s.row !== "number" || !Number.isInteger(s.row) || s.row < 1) fail("onSheet.row", "must be a row number as the sheet shows it");
      entry.onSheet = { tab: str(s.tab, "onSheet.tab"), row: s.row as number };
      if (entry.status === "filed" || entry.filed) fail("onSheet", "cannot be set on a filed scan");
      if (entry.discarded !== undefined || entry.duplicateOf !== undefined) fail("onSheet", "cannot be set together with discarded or duplicateOf");
    }
    if (o.personalCard !== undefined) {
      if (typeof o.personalCard !== "string" || !/^\d{4}$/.test(o.personalCard)) fail("personalCard", 'must be the card\'s last four digits, like "1111"');
      entry.personalCard = o.personalCard as string;
      if (entry.status === "filed" || entry.filed) fail("personalCard", "cannot be set on a filed scan");
      if (entry.onSheet || entry.discarded !== undefined || entry.duplicateOf !== undefined) fail("personalCard", "cannot be set together with onSheet, discarded or duplicateOf");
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
      if (owner) throw new Error(`Manifest entry ${JSON.stringify(e.driveName)}: parts ${JSON.stringify(name)} is already a part of ${JSON.stringify(owner.driveName)}`);
      partOf.set(part, e);
    }
  }
  for (const e of entries) {
    const owner = partOf.get(e);
    if (owner && e.parts) throw new Error(`Manifest entry ${JSON.stringify(e.driveName)}: parts must go on ${JSON.stringify(owner.driveName)}: this scan is itself a part of it`);
    if (e.duplicateOf === undefined) continue;
    if (owner) throw new Error(`Manifest entry ${JSON.stringify(e.driveName)}: duplicateOf cannot be set: this scan is a part of ${JSON.stringify(owner.driveName)}`);
    const kept = linked(e, "duplicateOf", e.duplicateOf);
    if (kept.duplicateOf !== undefined) throw new Error(`Manifest entry ${JSON.stringify(e.driveName)}: duplicateOf ${JSON.stringify(kept.driveName)} is a duplicate itself`);
    const keptOwner = partOf.get(kept);
    if (keptOwner) throw new Error(`Manifest entry ${JSON.stringify(e.driveName)}: duplicateOf ${JSON.stringify(kept.driveName)} is a part of ${JSON.stringify(keptOwner.driveName)}`);
  }
}

/** After a pull: new Drive files are added unread; every existing entry stays, filed ones included. */
export function mergePull(manifest: Manifest, listed: readonly PulledFile[]): Manifest {
  const known = new Set(manifest.entries.map((e) => e.fileId));
  const added = listed.filter((f) => !known.has(f.fileId)).map((f): ManifestEntry => ({ ...f, status: "new", read: null }));
  return { entries: [...manifest.entries, ...added] };
}

function asObject(v: unknown, where: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${where}: expected an object`);
  return v as Record<string, unknown>;
}
