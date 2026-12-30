// A stored line's Holds: the kind's own data, as compact JSON with a version, `{"v":1,…}`. Pure. Each kind registers a
// codec in kinds.ts that says what its Holds contains and which of its fields are Google's IDs.

import { scrubBankIds, scrubGoogleId } from "../bank-ids";

export interface HoldsCodec<T extends object = object> {
  /** The version it writes, from 1. It rises when what the Holds contains changes. */
  version: number;
  /**
   * The fields that hold an ID Google gave, or a list of them, by name at any depth, in this version or an earlier one.
   * Every other text is scrubbed whole.
   */
  googleIds: readonly string[];
  /**
   * The data in a Holds of this version or an earlier one, scrubbed and without its `v`; null when it isn't what the
   * kind holds. A person can edit the cell, so it checks every field and never throws.
   */
  read(data: Readonly<Record<string, unknown>>, version: number): T | null;
}

/**
 * What a line's Holds says: nothing, the kind's data, one a later version wrote, or text no version can read. The texts
 * are scrubbed whole, Google's IDs too, so they are never written back: only the tab has them as they were.
 */
export type Held =
  | { state: "none" }
  | { state: "read"; data: object }
  | { state: "later"; text: string }
  | { state: "unreadable"; text: string };

/**
 * The Holds cell for a line; blank for null. Every text in it is scrubbed of bank identifiers, and a field the codec
 * names as Google's ID keeps a bare run of digits. Throws when the codec couldn't read it back, or without a codec.
 */
export function formatHolds(data: object | null, codec: HoldsCodec | undefined): string {
  if (data === null) return "";
  if (codec === undefined) throw new Error("This kind has no Holds registered");
  if ("v" in data) throw new Error("A Holds can't have a field called v: it is the version's");
  const clean = scrubbed(data, codec, refuseName) as object;
  const text = JSON.stringify({ v: codec.version, ...clean });
  if (parseHolds(text, codec).state !== "read") throw new Error("A Holds must be what its kind registered");
  return text;
}

/**
 * What the Holds cell says, scrubbed again, since a person can type in it. A kind with no codec holds nothing in this
 * version, so any version in the cell is a later one.
 */
export function parseHolds(text: string, codec: HoldsCodec | undefined): Held {
  if (text.trim() === "") return { state: "none" };
  const unreadable: Held = { state: "unreadable", text: scrubBankIds(text) };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return unreadable;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return unreadable;
  const { v, ...fields } = json as Record<string, unknown>;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) return unreadable;
  if (codec === undefined || v > codec.version) return { ...unreadable, state: "later" };
  const data = codec.read(scrubbed(fields, codec, scrubBankIds) as Record<string, unknown>, v);
  return data === null ? unreadable : { state: "read", data };
}

/** The value with every text in it scrubbed, and each field's name as `nameOf` gives it. */
function scrubbed(value: unknown, codec: HoldsCodec, nameOf: (name: string) => string, isGoogleId = false): unknown {
  if (typeof value === "string") return isGoogleId ? scrubGoogleId(value) : scrubBankIds(value);
  if (Array.isArray(value)) return value.map((v) => scrubbed(v, codec, nameOf, isGoogleId));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, v]) => [
      nameOf(name),
      scrubbed(v, codec, nameOf, codec.googleIds.includes(name)),
    ]),
  );
}

/** A field's name is the code's, never a record's, so one that holds a bank identifier is never written. */
function refuseName(name: string): string {
  if (scrubBankIds(name) !== name) throw new Error("A Holds field's name can't hold a bank identifier");
  return name;
}
