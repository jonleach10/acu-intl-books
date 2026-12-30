// Setting a bank line's Category or Tag, worked out: what there is to choose from, and the cells a save changes, each
// with what it shows now, or why it can't be saved. Pure: it takes the month tab's cells as read and writes nothing.
//
// - People edit these cells by hand. What a cell holds already may stay, whatever it is, and a value the admin didn't
//   change is never written: spaces around a text, and the order of tags, are no change.
// - A cell that has a link, a chip or a formula in it as read is refused: a new text would lose it, and the log keeps no
//   formula for undo to put back. One added after that read isn't seen here, and the write compares only what the cell
//   shows, so the caller plans again from its last read before it.

import { scrubBankIds } from "../bank-ids";
import { CATEGORIES_TAB, type CategoryEntry } from "../settings";
import { type CellInfo, type CellValue, EMPTY_CELL, findHeader } from "../sheet-cells";
import type { SeenCell } from "../write-path/admin-overwrite";
import { sameName, sameTags, splitTags } from "./match";
import type { ValueSet } from "./offer";
import { TAGS_TAB } from "./tabs";

export type ValueColumn = "Category" | "Tag";

/** One cell of the bank line, by its column (0-based). */
interface CellAt {
  col: number;
  cell: CellInfo;
}

/** A bank line's Category and Tag cells. */
export interface ValueCells {
  tab: string;
  /** 0-based, as writeCells takes it. */
  row: number;
  category: CellAt;
  /** Null when the tab has no Tag column. */
  tag: CellAt | null;
}

/** What a value may be set to: the Categories tab, and the tags that are on (the rule table's). */
export interface ValueLists {
  categories: readonly CategoryEntry[];
  tags: readonly string[];
}

/** What the admin chooses from. Every text is scrubbed of bank identifiers; one sent back as it is changes nothing. */
export interface ValueChoices {
  category: {
    /** The cell's text; "" when it is empty. It is one of the choices, unless it is a list. */
    holds: string;
    choices: string[];
    /** A sentence to show with it. */
    says: string | null;
  };
  /**
   * Null when Tag isn't offered: the tab has no Tag column, or neither the program nor the line has tags. The choices have
   * each name once, as the Tags tab spells it, and `holds` spells it as the cell does: case and spaces make no other tag.
   * Saving the cell's spelling keeps it, and saving the tab's writes that.
   */
  tag: { holds: string[]; choices: string[]; says: string | null } | null;
}

/**
 * One cell to change, and what it shows now: for writeCells and, as it stands, for the admin's overwrite. `seen` and a
 * tag that stays are the cell's own text, so they may hold a bank identifier and never go to a screen.
 */
export interface ValueCell extends SeenCell {
  column: ValueColumn;
  value: Extract<CellValue, { kind: "text" | "clear" }>;
}

export type ValuePlan =
  /** None when nothing changed. */
  | { ok: true; cells: ValueCell[] }
  /** Nothing is written, though the other column could be. */
  | { ok: false; refusals: { column: ValueColumn; sentence: string }[] };

/**
 * The Category and Tag cells of the row (0-based) in a month tab. Throws a HeaderNotFoundError when the tab has no
 * Category column, or has either column twice.
 */
export function valueCells(tab: string, cells: readonly (readonly CellInfo[])[], row: number): ValueCells {
  const text = cells.map((r) => r.map((c) => c.text));
  const { rowIndex, columns } = findHeader(text, ["Date", "Vendor", "Amount", "Category"]);
  const header = text[rowIndex]!;
  const at = (col: number): CellAt => ({ col, cell: cells[row]?.[col] ?? EMPTY_CELL });
  const hasTag = header.some((h) => h.trim().toLowerCase() === "tag");
  return {
    tab,
    row,
    category: at(columns.Category!),
    tag: hasTag ? at(findHeader([header], ["Tag"]).columns.Tag!) : null,
  };
}

export function valueChoices(cells: ValueCells, { categories, tags }: ValueLists): ValueChoices {
  const text = textOf(cells.category);
  const names = categoriesIn(text, categories);
  const holds = scrubBankIds(text);
  return {
    category: {
      holds,
      choices: withHeld(
        categories.filter((c) => c.turnedOffOn === null).map((c) => c.name),
        names.length > 1 ? names.map(scrubBankIds) : holds === "" ? [] : [holds],
      ),
      says: heldSentence("Category", cells.category) ?? listSentence(names),
    },
    tag: cells.tag === null ? null : tagChoices(cells.tag, tags),
  };
}

function tagChoices(tag: CellAt, tags: readonly string[]): ValueChoices["tag"] {
  const holds = oneEach(splitTags(tag.cell.text).map(scrubBankIds));
  if (tags.length === 0 && holds.length === 0) return null;
  return { holds, choices: oneEach([...tags, ...holds]), says: heldSentence("Tag", tag) };
}

/** The list, then what the line holds that isn't on it. */
function withHeld(list: readonly string[], held: readonly string[]): string[] {
  return [...new Set([...list, ...held])];
}

/**
 * The cells that change when the admin saves `set`, or a sentence for each value that can't be saved. `cells` are as the
 * admin saw them, so the write refuses a cell that shows something else by then.
 */
export function planValueSet(cells: ValueCells, set: ValueSet, lists: ValueLists): ValuePlan {
  const planned: [ValueColumn, CellAt | null, Planned][] = [
    ["Category", cells.category, set.category === undefined ? null : categoryTo(cells.category, set.category, lists)],
    ["Tag", cells.tag, set.tags === undefined ? null : tagsTo(cells.tag, set.tags, lists)],
  ];
  const refusals = planned.flatMap(([column, , p]) => (p && "sentence" in p ? [{ column, sentence: p.sentence }] : []));
  if (refusals.length > 0) return { ok: false, refusals };
  return {
    ok: true,
    cells: planned.flatMap(([column, at, p]): ValueCell[] => {
      if (at === null || p === null || !("write" in p)) return [];
      const value: ValueCell["value"] = p.write === "" ? { kind: "clear" } : { kind: "text", text: p.write };
      return [{ tab: cells.tab, row: cells.row, col: at.col, column, seen: at.cell.text, value }];
    }),
  };
}

/** What one cell gets, or why it can't; null when it stays as it is. */
type Planned = { write: string } | { sentence: string } | null;

function categoryTo(at: CellAt, given: string, { categories }: ValueLists): Planned {
  const name = given.trim();
  const holds = textOf(at);
  if (isShown(holds, name)) return null;
  const refusal = heldSentence("Category", at);
  if (refusal !== null) return { sentence: refusal };
  if (name === "") return { write: "" };

  // One of the list the line holds, which may be turned off.
  const own = categoriesIn(holds, categories).find((c) => isShown(c, name));
  if (own !== undefined) return { write: own };
  const entry = categories.find((c) => sameName(c.name, name));
  if (entry === undefined)
    return { sentence: `"${scrubBankIds(name)}" isn't on the ${CATEGORIES_TAB} tab. Choose a Category that is.` };
  if (entry.turnedOffOn !== null)
    return { sentence: `"${scrubBankIds(entry.name)}" is turned off. Choose another Category.` };
  return { write: entry.name };
}

function tagsTo(at: CellAt | null, given: readonly string[], { tags }: ValueLists): Planned {
  const held = at === null ? [] : oneEach(splitTags(at.cell.text));
  const asked = given.map((t) => t.trim()).filter((t) => t !== "");
  const onTab = (name: string): string | undefined => tags.find((t) => sameName(t, name));
  const kept = held.flatMap((h) => {
    const named = asked.filter((t) => isShown(h, t) || sameName(h, t));
    if (named.length === 0) return [];
    // Asked for in another spelling than the cell's: the tab's goes in its place.
    return [named.every((t) => isShown(h, t)) ? h : (onTab(h) ?? h)];
  });
  const added = asked.filter((t) => !held.some((h) => isShown(h, t) || sameName(h, t)));
  if (added.length === 0 && sameTags(held, kept)) return null;
  if (at === null) return { sentence: "This month's tab has no Tag column, so a tag can't be set." };
  if (tags.length === 0 && added.length > 0) return { sentence: "The program has no tags, so a tag can't be set." };
  const refusal = heldSentence("Tag", at);
  if (refusal !== null) return { sentence: refusal };

  const found = added.map((t) => ({ asked: t, tag: onTab(t) }));
  const unknown = found.find((f) => f.tag === undefined);
  if (unknown !== undefined) {
    const name = scrubBankIds(unknown.asked);
    return { sentence: `"${name}" isn't on the ${TAGS_TAB} tab, or is turned off. Choose another tag.` };
  }
  return { write: [...new Set([...kept, ...found.map((f) => f.tag!)])].join(", ") };
}

/** One tag for each name, as it is first spelled: "events" and "Events" are one. */
function oneEach(tags: readonly string[]): string[] {
  return tags.filter((t, i) => tags.findIndex((other) => sameName(other, t)) === i);
}

function textOf(at: CellAt): string {
  return at.cell.text.trim();
}

/** Whether `given` is the held text, or that text as the admin is shown it. */
function isShown(held: string, given: string): boolean {
  return given === held || given === scrubBankIds(held);
}

/** Why a text can't take the place of what the cell holds, or null. */
function heldSentence(column: ValueColumn, { cell }: CellAt): string | null {
  const isLink = cell.links.length > 0 || cell.chipUris.length > 0;
  if (!isLink && !cell.formula) return null;
  return `The ${column} cell holds a ${isLink ? "link" : "formula"}. Ask support to change it.`;
}

function listSentence(names: readonly string[]): string | null {
  if (names.length < 2) return null;
  const shown = names.map(scrubBankIds).join(", ");
  return `This bank line has ${names.length === 2 ? "two" : "several"} Categories: ${shown}. Choose one to replace them.`;
}

/** The Categories in a cell, once each. A comma parts them, unless it is in the name of one on the Categories tab. */
function categoriesIn(text: string, categories: readonly CategoryEntry[]): string[] {
  const comma = (name: string): string => name.replace(/\s*,\s*/g, ", ");
  const isName = (name: string): boolean => categories.some((c) => sameName(comma(c.name), name));
  const parts = splitTags(text);
  const names: string[] = [];
  for (let i = 0; i < parts.length;) {
    let end = parts.length;
    while (end > i + 1 && !isName(parts.slice(i, end).join(", "))) end--;
    names.push(parts.slice(i, end).join(", "));
    i = end;
  }
  return [...new Set(names)];
}
