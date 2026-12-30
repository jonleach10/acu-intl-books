// One bank line for setting its Category and Tag: found by its key, in words, with what to choose from and what the vendor
// rules give it. Reads only. The save finds the line and the lists the same way (set-line.ts), so the two can't disagree.

import { scrubBankIds } from "../../shared/bank-ids";
import { compareDates } from "../../shared/dates";
import { findBankLine, readAmount } from "../../shared/items/bank-lines";
import { fingerprintOf, parseBankLineKey, type RowSubject } from "../../shared/items/key";
import type { YearMonth } from "../../shared/items/line";
import type { SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { moneyOf } from "../../shared/program-format";
import { categoryErrors, readRuleCells, ruleBook, RULES_NOT_SET_UP } from "../../shared/rules/load";
import { BY_VENDOR_COLUMN, rulesGive, sameName, splitTags } from "../../shared/rules/match";
import type { Cells, RuleBook } from "../../shared/rules/read";
import { ruleLines } from "../../shared/rules/rows";
import { type ValueCells, valueCells, valueChoices, type ValueLists } from "../../shared/rules/set-value";
import { TAGS_TAB } from "../../shared/rules/tabs";
import { ruleTextProblem } from "../../shared/rules/text-check";
import { type CellInfo, EMPTY_CELL, isCellEmpty, type TabCells } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import type { BankLineWords, LineDetail, LineRules } from "../api";
import { bankLineWords, readTab } from "./items";
import type { LineDeps } from "./kept-reads";
import { monthAndYear } from "./month-words";
import { moneyInTeller, RECORD_TAB, recordLines } from "../../shared/payment-side";
import type { ToolSeen } from "./program-source";
import { areBlank } from "./rules";
import { recordsInSheets } from "./stored-items";

export const LINE_CHANGED = "This bank line changed since you opened it. Read it again.";
export const NO_TOOL_FOR_CHOICES =
  "The Categories are in the tool spreadsheet, which isn't set up or can't be used. Call support.";
export const NO_CATEGORIES_TO_CHOOSE =
  "The Categories tab of the tool spreadsheet is empty, so there's no Category to choose. Call support.";
export const RULES_NEED_FIXING =
  "The vendor rules need fixing, so what they give this bank line can't be shown. Open Rules to see what's wrong.";

/** A bank line where it is now. Its cells are the sheet's own, so none of this is ever sent. */
export interface FoundLine {
  subject: RowSubject;
  month: YearMonth;
  tab: TabCells & { sheetId: number };
  /** Its Category and Tag cells, with its row. */
  values: ValueCells;
  /** The rest of it in words. */
  words: BankLineWords;
  /** Its Vendor cell as it is, for the rules. */
  vendor: string;
  /** Its amount shows money in: a "+". The import writes none, so without one it may be a payment in all the same. */
  showsIn: boolean;
  /** Its words as the log's Row is keeps them. */
  rowIs: string;
  /** Another line of the tab has its date and amount, so its key tells it only by its place among them. */
  hasEqual: boolean;
  seen: SeenParts;
  /** What `seen.line` is once these texts are in the row, by column, and nothing else in the tab has changed. */
  lineOnceWritten(texts: ReadonlyMap<number, string>): string;
}

/**
 * What the admin saw, a part each, so that a save goes by the cells it changes and by which line it is. A line with an
 * equal can take the other's place when a row is moved or taken out, so there `line` stands for how many there are and
 * for every cell of the row, its Category and Tag too: any change is another line, as far as anyone can tell.
 */
export interface SeenParts {
  line: string;
  category: string;
  tag: string;
}

/**
 * The line this key names, or null when it is gone or two tabs have one that fits. Tabs are listed first and only those
 * whose title fits are read. Throws a HeaderNotFoundError when its tab's columns aren't as expected.
 */
export async function findLine(
  sheets: Pick<SheetsPorts, "listTabs">,
  read: (title: string) => Promise<TabCells["cells"]>,
  key: string,
  program: Program,
): Promise<FoundLine | null> {
  const subject = parseBankLineKey(key);
  const month = subject && parseMonthTab(subject.tab);
  if (!subject || !month) return null;
  const money = moneyOf(program);
  const found: FoundLine[] = [];
  for (const { title, sheetId } of await sheets.listTabs()) {
    if (scrubBankIds(title) !== subject.tab) continue;
    const tab = { title, sheetId, cells: await read(title) };
    const row = findBankLine(subject, title, tab.cells, money);
    if (row === null) continue;
    const [shown] = readTab(tab, program);
    const { date, vendor, amount } = shown!.columns;
    const cells = tab.cells[row - 1]!;
    const values = valueCells(title, tab.cells, row - 1);
    const named = [date, vendor, amount].map((col) => cells[col]?.text ?? "");
    const equals = [...shown!.subjects.values()].filter(
      (s) => s.cents === subject.cents && compareDates(s.date, subject.date) === 0,
    ).length;
    const lineOf = (row: readonly CellInfo[]) =>
      fingerprintOf(equals > 1 ? [...named, String(equals), ...wholeRow(row)] : named);
    found.push({
      subject,
      month,
      tab,
      values,
      words: bankLineWords(shown!, row, program),
      vendor: cells[vendor]?.text ?? "",
      showsIn: readAmount(cells[amount], money)?.moneyIn ?? false,
      rowIs: named.join(" · "),
      hasEqual: equals > 1,
      seen: {
        line: lineOf(cells),
        category: seenText(values.category.cell.text),
        tag: values.tag === null ? NO_TAG_COLUMN : seenText(values.tag.cell.text),
      },
      lineOnceWritten: (texts) =>
        lineOf(cells.map((c, col) => (texts.has(col) ? { ...EMPTY_CELL, text: texts.get(col)! } : c))),
    });
  }
  return found.length === 1 ? found[0]! : null;
}

/** Every cell of a row that holds something, by its place: a read pads its rows to the tab's widest. */
function wholeRow(cells: readonly CellInfo[]): string[] {
  return cells.flatMap((c, col) =>
    isCellEmpty(c) ? [] : [JSON.stringify([col, c.text, c.links, c.chipUris, c.formula ?? false])],
  );
}

const NO_TAG_COLUMN = "none";

/** A cell's text as seven letters. A cell with only spaces is an empty one, as the write path has it. */
function seenText(text: string): string {
  return fingerprintOf([text.trim() === "" ? "" : text]);
}

const formatSeen = ({ line, category, tag }: SeenParts): string => [line, category, tag].join("-");

/** The parts of a LineDetail's `seen`, or null when it isn't one. */
export function parseSeen(seen: string): SeenParts | null {
  const [, line, category, tag] = /^([a-z]{7})-([a-z]{7})-([a-z]{7}|none)$/.exec(seen) ?? [];
  return line === undefined ? null : { line, category: category!, tag: tag! };
}

/** The Categories and tags to choose from, and the rules. What is null couldn't be read, and `missing` says why. */
export interface LineLists {
  lists: ValueLists | null;
  /** The rule book's table, when no rule on it is wrong. */
  table: RuleBook["table"] | null;
  missing: string[];
}

/**
 * Reads them from the tool spreadsheet, and the Tag column's own dropdown from the line's tab. A Category can be chosen
 * while a vendor rule is wrong, but not while a row of the Categories tab can't be read: it may be one turned off.
 * `finance` is null for a caller that sets no tag: the dropdown isn't read, and its tags aren't among those to choose.
 */
export async function readLists(
  tool: Pick<SheetsPorts, "listTabs" | "readTabs"> | null,
  finance: Pick<SheetsPorts, "readValidation"> | null,
  { tab, values }: FoundLine,
): Promise<LineLists> {
  if (tool === null) return { lists: null, table: null, missing: [NO_TOOL_FOR_CHOICES] };
  const [read, dropdown] = await Promise.all([
    readRuleCells(tool),
    values.tag === null || finance === null
      ? []
      : finance.readValidation(tab.title, values.tag.col).then((v) => v.options),
  ]);
  if (read === null) return { lists: null, table: null, missing: [RULES_NOT_SET_UP] };

  // Only what a payment in gets when no vendor rule decides it needs the setting, and that isn't asked here.
  const book = ruleBook(read, { otherCreditsCategory: "" });
  const wrongRule = book.problems.some((p) => p.level === "error" && p.tab !== "Settings" && p.tab !== "Categories");
  const wrongRules = areBlank(read) ? RULES_NOT_SET_UP : wrongRule ? RULES_NEED_FIXING : null;
  const { categories } = read.categories;
  const errors = categoryErrors(read.categories);
  const wrongCategories = errors.length > 0 ? errors : categories.length === 0 ? [NO_CATEGORIES_TO_CHOOSE] : [];
  return {
    lists:
      wrongCategories.length > 0 ? null : { categories, tags: tagsOffered(book, read.tabs.tags, dropdown, categories) },
    table: wrongRules === null ? book.table : null,
    missing: [...wrongCategories, ...(wrongRules === null ? [] : [wrongRules])],
  };
}

/**
 * The tags that are on, then those only the column's dropdown has. The Tags tab decides for every tag it names: one turned
 * off there, or on a row that can't be read, isn't offered. One with a comma would read back as two. A Category's name in
 * the dropdown is no tag: a Tag column inserted beside Category takes over its dropdown.
 */
function tagsOffered(
  { table }: RuleBook,
  tagsTab: Cells,
  dropdown: readonly string[],
  categories: ValueLists["categories"],
): string[] {
  const offered = [...(table.tags ?? [])];
  const isBlank = tagsTab.every((r) => r.every((c) => c.text.trim() === ""));
  const onTab = ruleLines(TAGS_TAB, tagsTab)?.lines.map((l) => l.cells.Tag.text) ?? (isBlank ? [] : null);
  // With no header row nobody can say which tags are off.
  if (onTab === null) return offered;
  for (const tag of dropdown.map((t) => t.trim())) {
    const known = [...offered, ...onTab, ...categories.map((c) => c.name)].some((t) => sameName(t, tag));
    if (tag !== "" && !known && !tag.includes(",") && ruleTextProblem(tag) === null) offered.push(tag);
  }
  return offered;
}

/** One line as the screen shows it; null when it is gone or two fit. Only the GET gives it kept reads (`LineReads`). */
export async function readLine(deps: LineDeps, tool: ToolSeen, key: string): Promise<LineDetail | null> {
  const { unlogged: ports, program } = deps;
  const sheets = await ports.openSheets(deps.withOpened);
  const found = await findLine(sheets, (title) => sheets.readCells(title), key, program);
  if (found === null) return null;
  const toolSheets = tool.state === "seen" ? await ports.openSheets(deps.targets().tool) : null;
  const inTool = tool.state === "seen" && tool.tabs.includes(RECORD_TAB);
  // The line's own year's sheet alone: no other's record has it.
  const itsSheet = deps.withOpened.sheets.filter(({ year }) => year === null || year === found.month.year);
  const [{ lists, table, missing }, record] = await Promise.all([
    readLists(toolSheets, sheets, found),
    inTool ? toolSheets!.readCells(RECORD_TAB).then(recordLines) : recordsInSheets(ports, itsSheet),
  ]);
  const { subject, tab, vendor, showsIn, values } = found;
  const moneyIn = moneyInTeller(
    record,
    lists?.categories,
  )({
    tab: tab.title,
    date: subject.date,
    amountCents: subject.cents,
    vendor,
    showsIn,
    category: values.category.cell.text,
  });
  return {
    line: found.words,
    month: monthAndYear(found.month),
    choices: lists && valueChoices(values, lists),
    rules: table && rulesFor(found, moneyIn, table, program),
    missing,
    seen: formatSeen(found.seen),
  };
}

/**
 * The line has no booking here, since the bank's exports aren't read, so the rules go by its Vendor. A line that nobody
 * can call a payment in or out is given no Category: the rules may have one for each.
 */
function rulesFor(
  { subject, tab, values, vendor }: FoundLine,
  moneyIn: boolean | null,
  table: RuleBook["table"],
  program: Program,
): LineRules {
  const row = {
    tab: tab.title,
    rowIndex: values.row,
    date: subject.date,
    amountCents: subject.cents,
    vendor,
    category: values.category.cell.text,
    tag: values.tag?.cell.text ?? null,
    booking: null,
  };
  const given = rulesGive(table, [row], [], program.vendorName, program.matchWindowDays);
  const category = moneyIn === null ? undefined : given.category[moneyIn ? "in" : "out"].get(0);
  return {
    category: scrubBankIds(category?.gives ?? ""),
    tags: splitTags(given.tag.get(0)?.gives ?? "").map(scrubBankIds),
    says: BY_VENDOR_COLUMN,
  };
}
