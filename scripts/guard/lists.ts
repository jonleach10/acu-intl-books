// The real-data lists: values that only a list can tell apart from other text, such as a card's last four, an
// Amazon order number or a person's name. They are read from the real files each time, so there is nothing derived
// to keep in sync. Vendor names aren't listed. The code uses made-up ones. Pure: the caller hands in each file's
// text. Nothing here prints a term, except `termOf` for support.

import { createHash } from "node:crypto";

export const TERM_KINDS = [
  "sheet-id",
  "drive-name",
  "card",
  "file-id",
  "message-id",
  "order-number",
  "payee",
  "named",
] as const;

export type TermKind = (typeof TERM_KINDS)[number];

export interface ListSources {
  /** config.json's text, or null when it can't be read. */
  config: string | null;
  /**
   * The counterparties of the bank exports' transfers, or null when the exports can't be read. A transfer's
   * counterparty that matches no vendor alias is most often a person.
   */
  transferCounterparties: readonly string[] | null;
  /** True for a counterparty a vendor alias matches. */
  isVendor: (counterparty: string) => boolean;
  /** Each manifest*.json's text under downloads/, or null for one that can't be read. */
  manifests: readonly (string | null)[];
  /** The names of the entries directly under downloads/, or null when the folder can't be read. */
  downloadNames: readonly string[] | null;
  /** The optional names file: one term per line, `#` starts a comment. Null when there is none. */
  named: string | null;
}

export interface Loaded {
  /** Null when a required source can't be read: the check then fails closed. */
  index: TermIndex | null;
  problems: string[];
  counts: Record<TermKind, number>;
  dropped: { short: number; allowed: number };
}

/** Lower case, compatibility form, every run of characters that aren't letters or digits as one space. */
export function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A term shorter than this, once normalised, is too common to tell from other words. A card's four digits aside. */
const MIN_TERM = 4;
const CARD = /^\d{4}$/;
/** An Amazon order number, as the downloads folder names its entries (a suffix may follow). */
const ORDER_NUMBER = /^([0-9D]\d{2}-\d{7}-\d{7})/;

export interface TermMatch {
  kind: TermKind;
  /** The term's place in the index: tells terms apart without naming one. */
  id: number;
}

/** The terms, matched as whole words: every run of words in a text is looked up by its length. */
export class TermIndex {
  private readonly byTerm = new Map<string, TermMatch>();
  private readonly lengths: number[];

  constructor(terms: Iterable<readonly [string, TermKind]>) {
    for (const [term, kind] of terms) if (!this.byTerm.has(term)) this.byTerm.set(term, { kind, id: this.byTerm.size });
    this.lengths = [...new Set([...this.byTerm.keys()].map((t) => t.split(" ").length))].sort((a, b) => a - b);
  }

  get size(): number {
    return this.byTerm.size;
  }

  /** The terms the text holds, each once, in the order first found, as kind and id. Never the terms. */
  matchesIn(text: string): TermMatch[] {
    const words = normalise(text).split(" ");
    const found = new Map<number, TermMatch>();
    for (let start = 0; start < words.length; start++) {
      for (const length of this.lengths) {
        if (start + length > words.length) break;
        const match = this.byTerm.get(words.slice(start, start + length).join(" "));
        if (match !== undefined) found.set(match.id, match);
      }
    }
    return [...found.values()];
  }

  /** The kinds of the terms the text holds, each once. */
  kindsIn(text: string): TermKind[] {
    return [...new Set(this.matchesIn(text).map((m) => m.kind))];
  }

  /**
   * The text with every term it holds replaced by `mask`, a run of terms by one mask. Words are matched as
   * `matchesIn` matches them, so run it on NFKC text: the compatibility form is what both see then.
   */
  maskIn(text: string, mask: string): string {
    const tokens = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
    // Each normalised word, with the token it came from.
    const words: { word: string; token: number }[] = [];
    tokens.forEach((t, i) => {
      for (const word of normalise(text.slice(t.start, t.end)).split(" ")) if (word) words.push({ word, token: i });
    });
    const hidden = new Set<number>();
    for (let start = 0; start < words.length; start++) {
      for (const length of this.lengths) {
        if (start + length > words.length) break;
        const run = words.slice(start, start + length);
        if (this.byTerm.has(run.map((w) => w.word).join(" "))) for (const w of run) hidden.add(w.token);
      }
    }
    let out = "";
    let at = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (!hidden.has(i)) continue;
      let last = i;
      while (hidden.has(last + 1)) last++;
      out += text.slice(at, tokens[i]!.start) + mask;
      at = tokens[last]!.end;
      i = last;
    }
    return out + text.slice(at);
  }

  /** A term's text, for support's own terminal only (`baseline --show-terms`). */
  termOf(id: number): string | undefined {
    for (const [term, match] of this.byTerm) if (match.id === id) return term;
    return undefined;
  }
}

const emptyCounts = (): Record<TermKind, number> =>
  Object.fromEntries(TERM_KINDS.map((k) => [k, 0])) as Record<TermKind, number>;

/** A term's entry in the allow list: the SHA-256 of its normalised form, so the list names no value. */
export function termHash(term: string): string {
  return createHash("sha256").update(normalise(term)).digest("hex");
}

/** The lists from the sources, less the allowed terms (by hash) and the too-short ones. */
export function listsFrom(src: ListSources, allowHashes: readonly string[]): Loaded {
  const problems: string[] = [];
  const raw: [string, TermKind][] = [];
  const add = (kind: TermKind, value: unknown) => {
    if (typeof value === "string" || typeof value === "number") raw.push([String(value), kind]);
  };

  const config = parse(src.config, "config.json", problems);
  if (config !== undefined) {
    const c = config as Record<string, unknown>;
    // Every key that names a spreadsheet, or a list of them: found, not listed, so a new one isn't missed.
    for (const [key, value] of Object.entries(c))
      if (/spreadsheetIds?$/i.test(key)) for (const id of [value].flat()) add("sheet-id", id);
    for (const key of ["sharedDriveName", "testDriveFolder", "receiptsInboxFolder"]) add("drive-name", c[key]);
    // A folder template's fixed words name the year and month folders.
    for (const key of ["yearFolderTemplate", "monthFolderTemplate"]) {
      const template = c[key];
      if (typeof template === "string") for (const part of template.split(/\{[^}]*\}/)) add("drive-name", part);
    }
    for (const card of arrayOf(c.personalCards)) add("card", card);
  }

  src.manifests.forEach((text, i) => {
    const manifest = parse(text, `manifest ${i + 1}`, problems);
    if (manifest === undefined) return;
    for (const e of arrayOf((manifest as Record<string, unknown>).entries)) {
      const entry = e as Record<string, Record<string, unknown> | undefined> & { fileId?: unknown };
      add("file-id", entry.fileId);
      add("file-id", (entry.filed?.merged as Record<string, unknown> | undefined)?.fileId);
      add("message-id", entry.source?.gmailMessageId);
    }
  });

  if (src.downloadNames === null) problems.push("downloads/ can't be read.");
  for (const name of src.downloadNames ?? []) {
    const order = ORDER_NUMBER.exec(name);
    if (order) add("order-number", order[1]);
  }

  if (src.transferCounterparties === null) problems.push("The bank exports can't be read.");
  for (const counterparty of src.transferCounterparties ?? [])
    if (!src.isVendor(counterparty)) add("payee", counterparty);

  for (const line of (src.named ?? "").split("\n")) {
    const term = line.replace(/#.*/, "").trim();
    if (term) add("named", term);
  }

  const allowed = new Set(allowHashes);
  const counts = emptyCounts();
  const dropped = { short: 0, allowed: 0 };
  const kept = new Map<string, TermKind>();
  for (const [value, kind] of raw) {
    const term = normalise(value);
    if (term === "") continue;
    if (kind === "card" ? !CARD.test(term) : term.length < MIN_TERM) {
      dropped.short++;
      continue;
    }
    if (allowed.has(termHash(term))) {
      dropped.allowed++;
      continue;
    }
    if (kept.has(term)) continue;
    kept.set(term, kind);
    counts[kind]++;
  }

  const required = src.config !== null && problems.length === 0;
  return { index: required ? new TermIndex(kept) : null, problems, counts, dropped };
}

function parse(text: string | null, name: string, problems: string[]): unknown {
  if (text === null) {
    problems.push(`${name} can't be read.`);
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null) return value;
    problems.push(`${name} isn't a JSON object.`);
  } catch {
    problems.push(`${name} isn't valid JSON.`);
  }
  return undefined;
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
