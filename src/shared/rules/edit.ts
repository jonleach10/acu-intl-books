// An admin's change to a vendor, credit or tag rule, worked out: the cells to write, or why it can't be made. Pure: it
// takes the tabs as read and writes nothing. No rule is ever removed, only turned off.
//
// - People edit these tabs by hand, so a rule is found by what makes it unique and by what it showed, never by its row
//   number. One that changed since, or is gone, is refused.
// - Every cell comes with what it shows now, and so do the rest of its row and the tab's header cells (`alsoSeen`).
//   An action that names them all in its overwrite is refused when a row or a column moved since the plan, up to the
//   write path's own read just before it writes. The rule's own other cells are logged beside the change and never written:
//   undo finds the rule by them, and leaves a rule that says something else by then.
// - A cell whose text a formula makes is never written over: the log keeps no formula, so undo couldn't put it back.
// - A new rule goes into empty cells under the last one, never an appended row, so undo can clear it.
// - The planner's own checks give the admin a sentence for each field. Then the changed tabs are read as readRules reads
//   them, and a change that gives any row one more error than it had is refused in the reader's words.

import { type CalendarDate, formatDate } from "../dates";
import type { CategoryUse } from "../settings";
import { type CellInfo, type CellValue, EMPTY_CELL, isCellEmpty } from "../sheet-cells";
import { categoryErrors, ruleBook, type RulesSheet } from "./load";
import { type RuleCategoryFill, type RuleMatchRow, rowsToFill, type RuleTagFill, sameName } from "./match";
import {
  GRID,
  isFlagOnly,
  ONLY_FOR,
  type RuleBook,
  RULE_HEADERS,
  type RuleColumns,
  ruleKey,
  type RuleProblem,
  type RuleSettings,
  type RuleTab,
  readMonths,
} from "./read";
import { type RuleLine, type RuleLines, ruleLines, type RuleRef, sameMonths, tidy } from "./rows";
import { CREDITS_TAB, TAGS_TAB, VENDORS_TAB } from "./tabs";
import { mayHoldBankId, ruleTextProblem } from "./text-check";

/** The rule tabs, the Categories and the setting, as read now. */
export interface RulesNow extends RulesSheet {
  settings: RuleSettings;
}

const TURNED_OFF = "Turned off on";

/** What the admin gives, by column. "" clears a cell. A column left out stays as it is, or blank in a new rule. */
export type RuleFields<T extends RuleTab> = Partial<Record<Exclude<RuleColumns[T], typeof TURNED_OFF>, string>>;

/** One of the three tabs' own. */
type PerTab<F extends { [T in RuleTab]: unknown }> = F[RuleTab];
type AnyRef = PerTab<{ [T in RuleTab]: RuleRef<T> }>;
type Line = PerTab<{ [T in RuleTab]: RuleLine<T> }>;
type Lines = PerTab<{ [T in RuleTab]: RuleLines<T> }>;

export type RuleChange =
  | PerTab<{ [T in RuleTab]: { do: "add"; tab: T; fields: RuleFields<T> } }>
  | PerTab<{ [T in RuleTab]: { do: "edit"; tab: T; rule: RuleRef<T>; fields: RuleFields<T> } }>
  | { do: "turn off" | "turn on"; tab: RuleTab; rule: AnyRef };

/**
 * A cell and what it shows now, for the write path's overwrite: its text as read, so it may hold a bank identifier
 * somebody typed and never goes to a screen.
 */
export interface CellSeen {
  tab: RuleTab;
  /** 0-based, as writeCells takes them. */
  row: number;
  col: number;
  seen: string;
  /** Set in `alsoSeen`, as the overwrite takes it: `logged` for the rule's own columns, `compared` for the rest. */
  stays?: "compared" | "logged";
}

export interface RuleCell extends CellSeen {
  column: string;
  value: Extract<CellValue, { kind: "text" | "clear" }>;
}

export interface FieldRefusal {
  /** The column whose field it belongs beside, or null for the change as a whole. */
  field: string | null;
  sentence: string;
}

/** The finance sheet's bank lines and what rowsToFill needs beside them. */
export interface BankLines<R extends RuleMatchRow> {
  rows: readonly R[];
  bank: Parameters<typeof rowsToFill>[3];
  vendorName: string;
  maxDays: number;
}

/** The empty Category and Tag cells the changed vendor rule fills. */
export interface RuleFills<R extends RuleMatchRow> {
  /** The rule's Bank text starts with, as the tab then has it. */
  bankText: string;
  categories: RuleCategoryFill<R>[];
  tags: RuleTagFill<R>[];
  /** Why none is filled though the rule may cover some; null when nothing holds them back. */
  withheld: string | null;
}

export type RulePlan<R extends RuleMatchRow = RuleMatchRow> =
  | {
      ok: true;
      /** The changed rule's own row comes first. Empty only from `ruleAsAsked`. */
      cells: RuleCell[];
      /** The other cells of every row written to, blank ones too, and the header cells of its tab. They stay as they are. */
      alsoSeen: CellSeen[];
      /** Null for a credit or tag rule, which fills nothing by itself, and when no bank lines were given. */
      fills: RuleFills<R> | null;
    }
  | {
      ok: false;
      /** At least one. */
      refusals: FieldRefusal[];
      /** What the rule says now, when it changed since the admin saw it. */
      now?: AnyRef["shows"];
    };

type Refused = Extract<RulePlan, { ok: false }>;
/** Cells to write by row (0-based) and column, before they are looked up on the tab. */
interface Write {
  tab: RuleTab;
  row: number;
  values: ReadonlyMap<string, string>;
}
type Tabs = { [T in RuleTab]: RuleLines<T> | null };

export function planRuleChange<R extends RuleMatchRow = RuleMatchRow>(
  now: RulesNow,
  change: RuleChange,
  opts: { today: CalendarDate; lines?: BankLines<R> },
): RulePlan<R> {
  const before = ruleBook(now, now.settings);
  const tabs = tabsOf(now);
  if (tabs[change.tab] === null) return refuse(null, noHeader(now, change.tab));

  const planned = writesOf(now, tabs, change, opts.today);
  if (!Array.isArray(planned)) return planned;
  if (planned.every((w) => w.values.size === 0))
    return refuse(null, "There's nothing to save: the rule already says this.");

  const { cells, alsoSeen } = cellsOf(now, tabs, planned);
  const formulas = cells.filter((c) => now.tabs[GRID[c.tab]][c.row]?.[c.col]?.formula);
  if (formulas.length > 0) {
    const sentence = (c: RuleCell) =>
      `The ${c.column} cell on the ${c.tab} tab holds a formula. Change it in the tool spreadsheet.`;
    return {
      ok: false,
      refusals: formulas.map((c) => ({ field: c.tab === change.tab ? c.column : null, sentence: sentence(c) })),
    };
  }
  const then = withCells(now, cells);
  const after = ruleBook(then, now.settings);
  const worse = newErrors(before, after);
  if (worse.length > 0) return { ok: false, refusals: worse.map((sentence) => ({ field: null, sentence })) };

  const fills = change.tab === VENDORS_TAB && opts.lines ? fillsOf(then, after, planned[0]!.row, opts.lines) : null;
  return { ok: true, cells, alsoSeen, fills };
}

/**
 * The plan of a change the tab shows already: no cell to write, and the bank lines still to fill. A rule can be in with its
 * lines not filled, as when Google stopped answering between the two, and the same request must then finish without
 * writing the rule again. Null when no one row shows the rule as asked, with all it wasn't asked for as it was.
 */
export function ruleAsAsked<R extends RuleMatchRow = RuleMatchRow>(
  now: RulesNow,
  change: RuleChange,
  opts: { lines?: BankLines<R> },
): Extract<RulePlan<R>, { ok: true }> | null {
  const tabs = tabsOf(now);
  const made = (tabs[change.tab]?.lines as Line[] | undefined)?.filter((l) => showsAsked(now, tabs, change, l)) ?? [];
  if (made.length !== 1) return null;
  const fills =
    change.tab === VENDORS_TAB && opts.lines
      ? fillsOf(now, ruleBook(now, now.settings), made[0]!.row - 1, opts.lines)
      : null;
  return { ok: true, cells: [], alsoSeen: [], fills };
}

function showsAsked(now: RulesNow, tabs: Tabs, change: RuleChange, line: Line): boolean {
  const isAsWas = (was: ByColumn, but: (column: string) => boolean) =>
    RULE_HEADERS[change.tab].every((c) => but(c) || showsAt(line, c) === (was[c] ?? ""));
  if (!("fields" in change))
    return (change.do === "turn off" ? isOff(line) : isOn(line)) && isAsWas(change.rule.shows, (c) => c === TURNED_OFF);

  const isNew = change.do === "add";
  // A new rule's blank fields are no fields. One that filled in a row with a flag left that row's own spelling, and flags.
  const given = new Map(Object.entries(change.fields as ByColumn).filter(([, t]) => !isNew || tidy(t ?? "") !== ""));
  const other = [...given].filter(([c, text]) => !isNew || !sameName(textAt(line, c), text ?? ""));
  const left = checked(now, tabs, change.tab, Object.fromEntries(other), line);
  if ("ok" in left || left.size > 0) return false;
  const isFlag = (c: string) => isNew && (FLAGS as readonly string[]).includes(c);
  return isAsWas(isNew ? {} : change.rule.shows, (c) => given.has(c) || isFlag(c));
}

function tabsOf(now: RulesNow): Tabs {
  return {
    [VENDORS_TAB]: ruleLines(VENDORS_TAB, now.tabs.vendors),
    [CREDITS_TAB]: ruleLines(CREDITS_TAB, now.tabs.credits),
    [TAGS_TAB]: ruleLines(TAGS_TAB, now.tabs.tags),
  };
}

/** The same rules with these cells written, for planning a second change on top of a first. The given one stays. */
export function withCells(now: RulesNow, cells: readonly RuleCell[]): RulesNow {
  const tabs = { ...now.tabs };
  for (const { tab, row, col, value } of cells) {
    const grid = tabs[GRID[tab]].map((r) => [...r]);
    while (grid.length <= row) grid.push([]);
    while (grid[row]!.length <= col) grid[row]!.push(EMPTY_CELL);
    grid[row]![col] = value.kind === "text" ? { ...EMPTY_CELL, text: value.text } : EMPTY_CELL;
    tabs[GRID[tab]] = grid;
  }
  return { ...now, tabs };
}

function refuse(field: string | null, sentence: string): Refused {
  return { ok: false, refusals: [{ field, sentence }] };
}

/** The reader's words for a tab whose header row it can't find. */
function noHeader(now: RulesNow, tab: RuleTab): string {
  const problem = ruleBook(now, now.settings).problems.find((p) => p.tab === tab && p.row === null)!;
  return `${problem.message} Call support.`;
}

/** What the change writes, the changed rule's own row first, or why it can't be made. */
function writesOf(now: RulesNow, tabs: Tabs, change: RuleChange, today: CalendarDate): Write[] | Refused {
  if (change.do === "add") return addTo(now, tabs, change.tab, change.fields);
  const line = findLine(tabs[change.tab]!, change.tab, change.rule);
  if ("ok" in line) return line;
  if (change.do === "edit") return editLine(now, tabs, line, change.fields);

  // With no date in Turned off on that can be read, the rule is neither on nor off, so either can be asked for.
  const off = line.turnedOffOn;
  if (off === null && change.do === "turn on") return refuse(null, "This rule is already on.");
  if (off !== null && off !== "unreadable" && change.do === "turn off")
    return refuse(null, "This rule is already turned off.");
  const date = change.do === "turn off" ? formatDate(today) : "";
  return [{ tab: line.tab, row: line.row - 1, values: new Map([[TURNED_OFF, date]]) }];
}

// A row whose Turned off on holds no date is neither.
const isOn = (line: Line): boolean => line.turnedOffOn === null;
const isOff = (line: Line): boolean => !isOn(line) && line.turnedOffOn !== "unreadable";

/** The one row that shows the rule as the admin saw it. */
function findLine(tab: Lines, title: RuleTab, rule: AnyRef): Line | Refused {
  const named = tab.lines.filter((l) => l.id !== null && l.id === rule.id);
  const same = named.filter((l) => RULE_HEADERS[title].every((c) => showsAt(l, c) === (rule.shows as ByColumn)[c]));
  if (same.length === 1) return same[0]!;
  if (same.length > 1) {
    const rows = same.map((l) => l.row);
    const which = `${rows.slice(0, -1).join(", ")} and ${rows.at(-1)}`;
    return refuse(null, `${title} rows ${which} show the same rule. Clear one of them in the tool spreadsheet.`);
  }
  if (named.length > 0)
    return { ...refuse(null, "This rule changed since you opened it. Reload the page."), now: named[0]!.shows };
  return refuse(null, `This rule isn't on the ${title} tab any more, or its text changed. Reload the page.`);
}

type ByColumn = Partial<Record<string, string>>;
const showsAt = (line: Line, column: string): string => (line.shows as ByColumn)[column] ?? "";
/** The cell's own text, bank identifier and all: never for the admin. */
const textAt = (line: Line, column: string): string =>
  tidy((line.cells as Partial<Record<string, CellInfo>>)[column]?.text ?? "");

/** The columns the admin gives a rule. */
function columnsOf(tab: RuleTab): string[] {
  return RULE_HEADERS[tab].filter((c) => c !== TURNED_OFF);
}

function addTo(now: RulesNow, tabs: Tabs, tab: RuleTab, fields: ByColumn): Write[] | Refused {
  const given = checked(now, tabs, tab, fields, null);
  if ("ok" in given) return given;
  const get = (c: string): string => given.get(c) ?? "";
  const same = tabs[tab]!.lines.filter((l) => l.key !== null && l.key === ruleKey(tab, get));

  // A row that only carries a flag for this bank text is filled in: its empty cells, and a flag given over a cell that
  // holds something else than Yes. Its bank text stays as it is spelled.
  const missing = incomplete(tab, get, null);
  if (missing.length > 0) return { ok: false, refusals: missing };
  if (same.length > 0) {
    const flag = same[0]!;
    if (tab !== VENDORS_TAB || !same.every((l) => isOn(l) && flagLine(l))) return refuse(...taken(tab, same, get));
    const values = [...given].filter(([c, value]) => value !== "" && !sameName(textAt(flag, c), value));
    return [{ tab, row: flag.row - 1, values: new Map(values) }];
  }

  const row = firstFreeRow(tabs[tab]!, now.tabs[GRID[tab]]);
  if (row >= now.rowCounts[GRID[tab]])
    return refuse(null, `The ${tab} tab has no empty row left under its last rule. Call support.`);
  return [{ tab, row, values: new Map([...given].filter(([, value]) => value !== "")) }];
}

/** The first row (0-based) under the last one the tab uses that has nothing in any column. It may be past the cells read. */
function firstFreeRow({ header, lines }: Lines, grid: readonly (readonly CellInfo[])[]): number {
  let row = lines.at(-1)?.row ?? header.rowIndex + 1;
  while (grid[row]?.some((c) => !isCellEmpty(c) || c.numberValue !== null || c.formula)) row++;
  return row;
}

function editLine(now: RulesNow, tabs: Tabs, line: Line, fields: ByColumn): Write[] | Refused {
  const { tab } = line;
  const values = checked(now, tabs, tab, fields, line);
  if ("ok" in values) return values;
  const get = (c: string): string => values.get(c) ?? textAt(line, c);
  const missing = incomplete(tab, get, line);
  if (missing.length > 0) return { ok: false, refusals: missing };

  const writes: Write[] = [{ tab, row: line.row - 1, values }];
  const key = ruleKey(tab, get);
  if (key === line.key) return writes;
  const others = tabs[tab]!.lines.filter((l) => l !== line);
  const same = others.filter((l) => l.key === key);
  if (same.length > 0) return refuse(...taken(tab, same, get));

  // The Tags tab names a vendor rule by its bank text, so its rows go with it. A second rule with the old text keeps
  // them; a row that only carries a flag for it doesn't.
  if (tab === VENDORS_TAB && tabs[TAGS_TAB] === null) return refuse("Bank text starts with", noHeader(now, TAGS_TAB));
  if (tab === VENDORS_TAB && !others.some((l) => l.key === line.key && !flagLine(l))) {
    const [from, to] = [textAt(line, "Bank text starts with"), get("Bank text starts with")];
    const naming = (text: string) =>
      (tabs[TAGS_TAB]?.lines ?? []).filter((t) => sameName(t.cells["Vendor rule"].text, text));
    const named = naming(from);
    // A Tags row may name the new text already, though no rule had it: the same tag twice would be a repeat.
    const twice = named.find((t) => t.key !== null && naming(to).some((o) => sameName(o.shows.Tag, t.shows.Tag)));
    if (twice)
      return refuse(
        "Bank text starts with",
        `A tag rule for "${twice.shows.Tag}" already names this bank text. Change that tag rule first.`,
      );
    const values = new Map([["Vendor rule", to]]);
    writes.push(...named.map((t): Write => ({ tab: TAGS_TAB, row: t.row - 1, values })));
  }
  return writes;
}

/** Why another row stands in the way of this key: the first of them that is off, else the first that is a rule. */
function taken(tab: RuleTab, same: readonly Line[], get: (column: string) => string): [string, string] {
  const line = same.find(isOff) ?? same.find((l) => tab !== VENDORS_TAB || !flagLine(l)) ?? same[0]!;
  const off = isOff(line);
  if (tab === TAGS_TAB) {
    const [kind, instead] = off ? ["turned-off tag", "Turn it on"] : ["tag", "Change that rule"];
    return ["Tag", `A ${kind} rule already has this tag and vendor rule. ${instead} instead.`];
  }
  const field =
    tab === VENDORS_TAB
      ? "Bank text starts with"
      : get("Text contains") === ""
        ? "Counterparty starts with"
        : "Text contains";
  const flag = tab === VENDORS_TAB && flagLine(line);
  if (off) return [field, `A turned-off ${flag ? "line" : "rule"} already has this bank text. Turn it on instead.`];
  if (flag) {
    const own = "This bank text has a line of its own on the Vendors tab";
    return isOn(line)
      ? [field, `${own}. Add a rule for that bank text, then turn this rule off.`]
      : [field, `${own}, and its Turned off on isn't a date. Turn that line on first.`];
  }
  return [field, "A rule already has this bank text. Change that rule instead."];
}

function flagLine(line: Line): boolean {
  return isFlagOnly((c) => textAt(line, c));
}

/** What the rule still needs before it can be saved. */
function incomplete(tab: RuleTab, get: (column: string) => string, line: Line | null): FieldRefusal[] {
  const blank = (column: string, more = ""): FieldRefusal[] =>
    get(column) === "" ? [{ field: column, sentence: `Fill in ${column}.${more}` }] : [];
  switch (tab) {
    case VENDORS_TAB: {
      const none = (["Vendor", "Category", "Credit category"] as const).every((c) => get(c) === "");
      if (line !== null && flagLine(line) && none && !isFlagOnly(get)) {
        const cleared = FLAGS.filter((c) => textAt(line, c).toLowerCase() === "yes");
        return cleared.map((field) => ({ field, sentence: "To remove this flag, turn the line off." }));
      }
      // Clearing a rule's Vendor would leave a row that is no rule: that is removing it.
      const wasRule = line !== null && textAt(line, "Vendor") !== "";
      const vendor = isFlagOnly(get) && !wasRule ? [] : blank("Vendor", wasRule ? TURN_IT_OFF : "");
      return [...blank("Bank text starts with"), ...vendor];
    }
    case CREDITS_TAB: {
      const one = (get("Counterparty starts with") === "") !== (get("Text contains") === "");
      const sentence = "Fill in Counterparty starts with or Text contains, not both.";
      return [...(one ? [] : [{ field: "Counterparty starts with", sentence }]), ...blank("Category")];
    }
    case TAGS_TAB:
      return blank("Tag");
  }
}

const FLAGS = ["Never send to Claude", "Don't offer again"] as const;
const TURN_IT_OFF = " To stop using the rule, turn it off.";
const BANK_REFERENCE = "This text holds a bank reference. Use the name part only.";
/** Far longer than any bank text or name, and short enough for a cell, the log and the list to show whole. */
const LONGEST_TEXT = 200;
const TOO_LONG = `This text is too long. Use ${LONGEST_TEXT} characters or fewer.`;
const MAYBE_BANK_REFERENCE = "This text may hold a bank reference. Use the name part only.";

/**
 * The fields that change, as they are written, or a refusal for each one that can't be. A field that says what its cell
 * shows is no change, so a form may send every field back.
 */
function checked(
  now: RulesNow,
  tabs: Tabs,
  tab: RuleTab,
  fields: ByColumn,
  line: Line | null,
): Map<string, string> | Refused {
  const values = new Map<string, string>();
  const refusals: FieldRefusal[] = [];
  for (const column of columnsOf(tab)) {
    const given = fields[column];
    if (given === undefined) continue;
    const text = tidy(given);
    const shows = line === null ? "" : showsAt(line, column);
    if (text === shows) continue;
    if (text.length > LONGEST_TEXT) {
      refusals.push({ field: column, sentence: TOO_LONG });
      continue;
    }
    // A cell with a bank identifier shows "…" in its place, and that must never be written over the text itself.
    const shortened = line !== null && ruleTextProblem(textAt(line, column)) !== null && text.includes("…");
    if (shortened || ruleTextProblem(text) !== null) {
      refusals.push({ field: column, sentence: BANK_REFERENCE });
      continue;
    }
    // As the rule import looks at it. Months are written anew from what they say, and eight of them read as a number.
    if (column !== "Months" && mayHoldBankId(text)) {
      refusals.push({ field: column, sentence: MAYBE_BANK_REFERENCE });
      continue;
    }
    const value = text === "" ? { write: "" } : asWritten(now, tabs, tab, column, text, line);
    if ("sentence" in value) refusals.push({ field: column, sentence: value.sentence });
    else if (value.write !== shows) values.set(column, value.write);
  }
  return refusals.length > 0 ? { ok: false, refusals } : values;
}

type Written = { write: string } | { sentence: string };

/** One field's text as its cell takes it: spelled as the tab it comes from spells it. */
function asWritten(now: RulesNow, tabs: Tabs, tab: RuleTab, column: string, text: string, line: Line | null): Written {
  switch (column) {
    case "Category":
      return category(now, text, tab === CREDITS_TAB ? "credit" : "debit");
    case "Credit category":
      return category(now, text, "credit");
    case "Never send to Claude":
    case "Don't offer again":
      return text.toLowerCase() === "yes" ? { write: "Yes" } : { sentence: `${column} can only be Yes or blank.` };
    case "Tag": {
      if (text.includes(","))
        return {
          sentence:
            "A tag can't hold a comma, because a bank line's tags are joined with commas. Add each tag on its own.",
        };
      // A tag keeps the spelling its other lines have: two spellings would be two tags on the bank lines.
      const spelled = tabs[TAGS_TAB]?.lines.find((l) => l !== line && sameName(l.shows.Tag, text));
      return { write: spelled ? spelled.shows.Tag : text };
    }
    case "Vendor rule": {
      const rule = tabs[VENDORS_TAB]?.lines.find(
        (l) => sameName(textAt(l, "Bank text starts with"), text) && !flagLine(l),
      );
      return rule
        ? { write: textAt(rule, "Bank text starts with") }
        : { sentence: `No vendor rule has the bank text "${text}". Choose one that is on Vendors, or add it first.` };
    }
    case "Months":
      return readMonths(text) === "unreadable"
        ? { sentence: "Months takes month names or numbers from 1 to 12, separated by commas, such as Sep, Oct." }
        : { write: sameMonths(text) };
    default:
      return { write: text };
  }
}

function category({ categories: read }: RulesNow, text: string, use: Exclude<CategoryUse, "both">): Written {
  const found = read.categories.find((c) => sameName(c.name, text));
  if (!found) {
    if (categoryErrors(read).length > 0)
      return { sentence: `"${text}" can't be checked, because the Categories tab has a problem. Call support.` };
    // As readRules: while the tab is empty, no Category is checked.
    if (read.categories.length === 0) return { write: text };
    return { sentence: `"${text}" isn't on the Categories tab. Choose a Category that is.` };
  }
  if (found.usedFor !== "both" && found.usedFor !== use)
    return {
      sentence: `"${found.name}" is for ${ONLY_FOR[found.usedFor]} only. Choose a Category for ${ONLY_FOR[use]}.`,
    };
  if (found.turnedOffOn !== null) return { sentence: `"${found.name}" is turned off. Choose another Category.` };
  return { write: found.name };
}

/** The writes as cells with what each shows now, in column order, and the cells that say they are still the right ones. */
function cellsOf(now: RulesNow, tabs: Tabs, writes: readonly Write[]): { cells: RuleCell[]; alsoSeen: CellSeen[] } {
  const cells: RuleCell[] = [];
  const alsoSeen: CellSeen[] = [];
  const seenAt = (tab: RuleTab, row: number, col: number): CellSeen => ({
    tab,
    row,
    col,
    seen: now.tabs[GRID[tab]][row]?.[col]?.text ?? "",
  });
  for (const { tab, row, values } of writes) {
    const { rowIndex, columns } = tabs[tab]!.header;
    const written = new Map<number, string>();
    for (const column of RULE_HEADERS[tab]) {
      const value = values.get(column);
      if (value === undefined) continue;
      const col = columns[column]!;
      written.set(col, value);
      const cell: RuleCell["value"] = value === "" ? { kind: "clear" } : { kind: "text", text: value };
      cells.push({ ...seenAt(tab, row, col), column, value: cell });
    }
    // The whole row, columns of somebody's own and blank cells too: a new rule's row must still be empty.
    const grid = now.tabs[GRID[tab]];
    const width = Math.max(grid[rowIndex]!.length, grid[row]?.length ?? 0);
    const own = new Set(RULE_HEADERS[tab].map((c) => columns[c]!));
    for (let col = 0; col < width; col++)
      if (!written.has(col)) alsoSeen.push({ ...seenAt(tab, row, col), stays: own.has(col) ? "logged" : "compared" });
  }
  // A blank column put between two others can leave every cell of the row looking the same. The header row shows it.
  for (const tab of new Set(writes.map((w) => w.tab))) {
    const { rowIndex, columns } = tabs[tab]!.header;
    alsoSeen.push(
      ...RULE_HEADERS[tab].map((c) => ({ ...seenAt(tab, rowIndex, columns[c]!), stays: "compared" as const })),
    );
  }
  return { cells, alsoSeen };
}

/** The errors of every row, or tab, that has more of them than it had. */
function newErrors(before: RuleBook, after: RuleBook): string[] {
  const errors = (book: RuleBook) =>
    Map.groupBy(
      book.problems.filter((p) => p.level === "error"),
      (p: RuleProblem) => `${p.tab} ${p.row}`,
    );
  const had = errors(before);
  return [...errors(after)].flatMap(([at, now]) => {
    const was = had.get(at) ?? [];
    if (now.length <= was.length) return [];
    return now.filter((p) => !was.some((w) => w.message === p.message)).map((p) => p.message);
  });
}

const WITHHELD = "No bank lines are filled until the problems in the rules are fixed.";

/** What the rule on this row (0-based) fills once the change is made. Nothing while it is off, or only a flag. */
function fillsOf<R extends RuleMatchRow>(
  then: RulesNow,
  after: RuleBook,
  row: number,
  lines: BankLines<R>,
): RuleFills<R> {
  const changed = ruleLines(VENDORS_TAB, then.tabs.vendors)!.lines.find((l) => l.row === row + 1)!;
  const none = { bankText: textAt(changed, "Bank text starts with"), categories: [], tags: [], withheld: null };
  if (isOff(changed) || flagLine(changed)) return none;
  // A rule with an error is left out of the table, and may be this one, or decide a line this one would fill.
  const rule = after.table.vendors.find((v) => sameName(v.match, changed.cells["Bank text starts with"].text));
  const wrong = after.problems.some((p) => p.level === "error") || categoryErrors(then.categories).length > 0;
  if (rule === undefined || wrong) return { ...none, withheld: WITHHELD };
  return { ...none, ...rowsToFill(rule, after.table, lines.rows, lines.bank, lines.vendorName, lines.maxDays) };
}
