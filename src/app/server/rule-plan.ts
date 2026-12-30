// A change to a rule as the app plans it: the rule tabs and every open finance sheet's bank lines read, what the change
// writes, and the bank lines it fills. The preview and the save both go through here, so they can't disagree. Reads only.
//
// - The app has no bookings, so a line goes by its Vendor. Whether it gets the rule's Category or its Credit category is
//   the import record's to say, or the "+" before its amount (payment-side.ts). When neither does, it gets no Category.
// - The preview's digest stands for the change and for each cell it fills, by the line's own words and the value. A save
//   may fill fewer cells than the admin saw, never another one: a cell filled since is left alone, and a line that would
//   be filled and wasn't in the preview is a new preview.

import { createHash } from "node:crypto";
import { scrubBankIds } from "../../shared/bank-ids";
import type { CalendarDate } from "../../shared/dates";
import { readAmount, readDate } from "../../shared/items/bank-lines";
import { fingerprintOf } from "../../shared/items/key";
import type { SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { moneyOf } from "../../shared/program-format";
import {
  type CellSeen,
  type FieldRefusal,
  planRuleChange,
  ruleAsAsked,
  type RuleCell,
  type RuleChange,
  type RuleFills,
  type RulesNow,
  withCells,
} from "../../shared/rules/edit";
import { readRuleTabs, RULES_NOT_SET_UP } from "../../shared/rules/load";
import { type RuleMatchRow, splitTags } from "../../shared/rules/match";
import { GRID, RULE_HEADERS, type RuleTab } from "../../shared/rules/read";
import { ruleLines, tidy } from "../../shared/rules/rows";
import { valueCells } from "../../shared/rules/set-value";
import { CREDITS_TAB, TAGS_TAB, VENDORS_TAB } from "../../shared/rules/tabs";
import { SETTINGS_TAB } from "../../shared/settings";
import { findHeader, holdsNothing, type TabCells } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import type { SeenCell } from "../../shared/write-path/admin-overwrite";
import type { RulePreview, RuleRefused } from "../api";
import { NO_CATEGORIES_TO_CHOOSE } from "./lines";
import { dayOf } from "./month-tabs";
import { hasRecord, moneyInTeller, RECORD_TAB, recordLines } from "../../shared/payment-side";
import { areBlank, otherCreditsCategoryIn, rulesView } from "./rules";
import { recordsInSheets } from "./stored-items";
import type { ReadWork, Refusal } from "./work-ports";

export const RULE_GONE = "This rule isn't on its tab any more, or its text changed. Read the rules again.";
export const RULE_CHANGED = "This rule changed since you opened it. Here is how it is now.";

type RulePlanWork = Pick<ReadWork, "ports" | "sheets" | "program" | "targets">;

/** A month tab's place, and the header cells a write there is held against. */
interface MonthTab {
  title: string;
  sheetId: number;
  headers: SeenCell[];
}

/** A bank line with what a write to it needs. Its cells are the sheet's own text, so none of this is ever sent. */
export interface BankLine extends RuleMatchRow {
  on: MonthTab;
  /** Its date, vendor, amount and place among equal lines, as seven letters. */
  id: string;
  /** The cells that say it is this line. */
  words: SeenCell[];
  categoryCol: number;
  tagCol: number | null;
  /** Whether each cell holds nothing at all. */
  empty: { category: boolean; tag: boolean };
}

/** One bank line the change fills, both its cells together. */
export interface LineFill {
  line: BankLine;
  /** 0-based columns, each with the text it gets. */
  cells: { column: "Category" | "Tag"; col: number; text: string }[];
}

export interface PlannedRule {
  change: RuleChange;
  /** None when the tab shows the rule as asked already. */
  cells: RuleCell[];
  alsoSeen: CellSeen[];
  fills: LineFill[];
  withheld: string | null;
  /** The vendor rule's bank text, for why a line was filled. */
  bankText: string;
  /** What the previewed cells are held against: each line's cells as they are now, named as the digest names them. */
  held: ReadonlySet<string>;
  /** The cells that hold nothing now, named as the digest names them but for the value. */
  empty: ReadonlySet<string>;
}

/** The change a request's body asks for, or null when it isn't one. Turned off on is the app's to write, so it's left out. */
export function changeIn(body: unknown): RuleChange | null {
  const { do: act, tab, rule, fields } = recordOf(body);
  if (tab !== VENDORS_TAB && tab !== CREDITS_TAB && tab !== TAGS_TAB) return null;
  // A form may send every field back as it was shown, and this one says what the rule was then.
  const given = textsOf(fields, tab);
  if (given !== null) delete given["Turned off on"];
  const { id, shows } = recordOf(rule);
  const shown = textsOf(shows, tab);
  const isNamed = typeof id === "string" && shown !== null && Object.keys(shown).length === RULE_HEADERS[tab].length;
  // Checked by hand above: each column is the tab's own, and its value a text.
  if (act === "add" && given !== null) return { do: act, tab, fields: given } as RuleChange;
  if (act === "edit" && given !== null && isNamed)
    return { do: act, tab, rule: { id, shows: shown }, fields: given } as RuleChange;
  if ((act === "turn off" || act === "turn on") && isNamed)
    return { do: act, tab, rule: { id, shows: shown } } as RuleChange;
  return null;
}

function recordOf(value: unknown): Partial<Record<string, unknown>> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** The tab's columns among these, in the tab's order; null when one isn't a text, or there is nothing to read. */
function textsOf(value: unknown, tab: RuleTab): Record<string, string> | null {
  if (typeof value !== "object" || value === null) return null;
  const given = value as Record<string, unknown>;
  const columns = RULE_HEADERS[tab].filter((c) => given[c] !== undefined);
  if (columns.some((c) => typeof given[c] !== "string")) return null;
  return Object.fromEntries(columns.map((c) => [c, given[c] as string]));
}

/** The tool spreadsheet, and its tabs once listed. */
interface OpenTool {
  sheets: Pick<SheetsPorts, "listTabs" | "readCells" | "readTabs">;
  tabs: Awaited<ReturnType<SheetsPorts["listTabs"]>>;
}

async function openTool({ ports, targets }: Pick<RulePlanWork, "ports" | "targets">): Promise<OpenTool> {
  const sheets = await ports.openSheets(targets.tool);
  return { sheets, tabs: await sheets.listTabs() };
}

/** What the rule tabs show now, for a plan or for a view of one rule. Null while they aren't set up. */
async function readRules({ sheets, tabs }: OpenTool): Promise<RulesNow | null> {
  const [read, settings] = await Promise.all([readRuleTabs(sheets, tabs), sheets.readCells(SETTINGS_TAB)]);
  if (read === null || areBlank(read)) return null;
  return { ...read, settings: { otherCreditsCategory: otherCreditsCategoryIn(settings) ?? "" } };
}

/** The rule as the list would show it now; null when no row has its text, and when two do there is no one rule to show. */
export async function ruleNow(
  work: Pick<RulePlanWork, "ports" | "targets" | "program">,
  change: RuleChange,
): Promise<RuleRefused["rule"]> {
  const now = await readRules(await openTool(work));
  return now === null ? undefined : ruleIn(now, change, work.program);
}

function ruleIn(now: RulesNow, change: RuleChange, program: Program): RuleRefused["rule"] {
  if (change.do === "add") return undefined;
  const view = rulesView(now, now.settings.otherCreditsCategory || null, program);
  const named = view[GRID[change.tab]].filter((r) => r.id === change.rule.id);
  return named.length > 1 ? undefined : (named[0] ?? null);
}

/** What rules are planned on: the rule tabs, and every open finance sheet's month tabs with their bank lines. */
export interface RuleGround extends LinesRead {
  now: RulesNow;
}

export async function readGround(
  work: RulePlanWork,
  { withLines }: { withLines: boolean },
): Promise<RuleGround | { refuse: Refusal }> {
  const tool = await openTool(work);
  const [now, lines] = await Promise.all([
    readRules(tool),
    withLines ? readBankLines(work, tool) : { months: [], rows: [] },
  ]);
  if (now === null) return { refuse: { status: 422, body: { error: RULES_NOT_SET_UP } } };
  if ("wrong" in lines) return { refuse: { status: 422, body: { error: lines.wrong } } };
  return { now, ...lines };
}

/**
 * Plans the change from the tabs as they are now. `again` is for a save, which may be sent a second time: a rule that is
 * there as asked is then no refusal. A preview says so only while the rule still has lines to fill.
 */
export async function planChange(
  work: RulePlanWork,
  change: RuleChange,
  { again }: { again: boolean },
): Promise<{ go: PlannedRule } | { refuse: Refusal }> {
  const { ports, program } = work;
  // Only a vendor rule that is on fills anything.
  const canFill = change.tab === VENDORS_TAB && change.do !== "turn off";
  const ground = await readGround(work, { withLines: canFill });
  if ("refuse" in ground) return ground;
  const { now, rows } = ground;

  const lines = { rows, bank: [], vendorName: program.vendorName, maxDays: program.matchWindowDays };
  const plan = planRuleChange(now, change, { today: dayOf(ports.now()), lines });
  const planned = plan.ok ? plan : ruleAsAsked(now, change, { lines });
  const fills = planned?.fills ?? null;
  const toFill = fills === null ? [] : lineFills(fills);
  if (planned === null || (!plan.ok && !again && toFill.length === 0)) {
    return { refuse: refusalOf(now, change, plan.ok ? [] : plan.refusals, program) };
  }
  const missing = noCategories(now, change);
  if (missing.length > 0) return { refuse: unsaved(missing) };
  return {
    go: {
      change,
      cells: planned.cells,
      alsoSeen: planned.alsoSeen,
      fills: toFill,
      withheld: fills?.withheld ?? null,
      bankText: fills?.bankText ?? "",
      held: new Set(rows.flatMap(heldBy)),
      empty: new Set(rows.flatMap(emptyIn)),
    },
  };
}

/** Several changes as one write: each cell once, with what it shows now. */
export interface RulesWrite {
  cells: RuleCell[];
  alsoSeen: CellSeen[];
  /** The rules once it is written. */
  then: RulesNow;
}

/**
 * Plans the changes one on top of the other, as one write; or why one can't be made, a sentence beside each field of the
 * Vendors tab.
 */
export function planInTurn(
  now: RulesNow,
  changes: readonly RuleChange[],
  today: CalendarDate,
): RulesWrite | { refusals: FieldRefusal[] } {
  const at = ({ tab, row, col }: CellSeen): string => [tab, row, col].join("|");
  const cells = new Map<string, RuleCell>();
  const alsoSeen = new Map<string, CellSeen>();
  let then = now;
  for (const change of changes) {
    const plan = planRuleChange(then, change, { today });
    const refusals = plan.ok ? noCategories(then, change) : plan.refusals;
    if (!plan.ok || refusals.length > 0)
      return { refusals: refusals.map((r) => (change.tab === VENDORS_TAB ? r : { ...r, field: null })) };
    // What a cell shows now is what the first change to look at it found.
    for (const c of plan.cells) cells.set(at(c), { ...c, seen: (cells.get(at(c)) ?? c).seen });
    for (const c of plan.alsoSeen) if (!alsoSeen.has(at(c))) alsoSeen.set(at(c), c);
    then = withCells(then, plan.cells);
  }
  return {
    cells: [...cells.values()],
    alsoSeen: [...alsoSeen].flatMap(([key, c]) => (cells.has(key) ? [] : [c])),
    then,
  };
}

/** With no Category on the Categories tab there is none to choose, and the reader would take any. */
function noCategories(now: RulesNow, change: RuleChange): FieldRefusal[] {
  if (!("fields" in change) || now.categories.categories.length > 0) return [];
  const given = change.fields as Partial<Record<string, string>>;
  const was = change.do === "edit" ? (change.rule.shows as Partial<Record<string, string>>) : {};
  return ["Category", "Credit category"]
    .filter((c) => (given[c] ?? "").trim() !== "" && given[c] !== was[c])
    .map((field) => ({ field, sentence: NO_CATEGORIES_TO_CHOOSE }));
}

/** A rule that changed or is gone is a 409 with the rule as it is now. Anything else is what the admin can put right. */
function refusalOf(now: RulesNow, change: RuleChange, refusals: readonly FieldRefusal[], program: Program): Refusal {
  const rule = ruleLines(change.tab, now.tabs[GRID[change.tab]]) === null ? undefined : ruleIn(now, change, program);
  if (rule === null) return { status: 409, body: { error: RULE_GONE, rule } satisfies RuleRefused };
  const shown = change.do === "add" ? null : (change.rule.shows as Record<string, string>);
  const isChanged = rule !== undefined && Object.entries(rule.shows).some(([c, text]) => text !== shown?.[c]);
  if (isChanged) return { status: 409, body: { error: RULE_CHANGED, rule } satisfies RuleRefused };
  return unsaved(refusals);
}

function unsaved(refusals: readonly FieldRefusal[]): Refusal {
  const error = refusals.map((r) => r.sentence).join(" ");
  return { status: 422, body: { error, refusals: [...refusals] } satisfies RuleRefused };
}

const COLUMNS = ["Date", "Vendor", "Amount", "Category"] as const;

/**
 * Why a month tab's bank lines can't be read, in words that name the tab and the column; null when they can. Trying again
 * changes nothing until somebody puts it right in the sheet.
 */
function wrongColumns({ title, cells }: TabCells): string | null {
  const names = cells.slice(0, 10).map((r) => r.map((c) => tidy(c.text).toLowerCase()));
  const has = (row: readonly string[], column: string) => row.filter((n) => n === column.toLowerCase()).length;
  const found = (row: readonly string[]) => COLUMNS.filter((c) => has(row, c) > 0).length;
  const header = names.reduce((best, row) => (found(row) > found(best) ? row : best), []);
  const missing = COLUMNS.filter((c) => has(header, c) === 0);
  const twice = [...COLUMNS, "Tag"].filter((c) => has(header, c) > 1);
  if (missing.length + twice.length === 0) return null;
  const tab = `The ${scrubBankIds(title)} tab of the finance sheet`;
  const says = [
    ...missing.map((c) => `${tab} has no ${c} column.`),
    ...twice.map((c) => `${tab} has more than one ${c} column.`),
  ];
  return `${says.join(" ")} Ask support to put that right. Until then no vendor rule can be saved.`;
}

/** The month tabs as read, and every bank line of them. */
interface LinesRead {
  months: (Awaited<ReturnType<SheetsPorts["listTabs"]>>[number] & TabCells)[];
  rows: BankLine[];
}

/**
 * Every bank line of every month tab, as fill-categories takes one: a row with a vendor and an amount that can be read. Or
 * what is wrong with the first month tab whose columns aren't as expected.
 */
async function readBankLines(
  { ports, sheets, program, targets }: RulePlanWork,
  tool: OpenTool,
): Promise<LinesRead | { wrong: string }> {
  const tabs = (await sheets.listTabs()).filter((t) => parseMonthTab(t.title) !== null);
  if (tabs.length === 0) return { months: [], rows: [] };
  const money = moneyOf(program);
  const [read, record] = await Promise.all([
    sheets.readTabs(tabs.map((t) => t.title)),
    hasRecord(tool.tabs)
      ? tool.sheets.readCells(RECORD_TAB).then(recordLines)
      : recordsInSheets(ports, targets.financeSheets),
  ]);
  const wrong = read.map(wrongColumns).find((w) => w !== null);
  if (wrong !== undefined) return { wrong };
  const tellMoneyIn = moneyInTeller(record);
  const rows = read.flatMap(({ title, cells }, at) => {
    const { rowIndex, columns } = findHeader(
      cells.map((r) => r.map((c) => c.text)),
      COLUMNS,
    );
    const seen = (row: number, col: number): SeenCell => ({
      tab: title,
      row,
      col,
      seen: cells[row]?.[col]?.text ?? "",
      stays: "compared",
    });
    const words = [columns.Date!, columns.Vendor!, columns.Amount!];
    const header = valueCells(title, cells, rowIndex);
    const valueCols = [header.category.col, ...(header.tag === null ? [] : [header.tag.col])];
    const on: MonthTab = {
      title,
      sheetId: tabs[at]!.sheetId,
      headers: [...words, ...valueCols].map((col) => seen(rowIndex, col)),
    };
    const places = new Map<string, number>();
    return cells.flatMap((cellsOfRow, row): BankLine[] => {
      if (row <= rowIndex) return [];
      const [date, vendor, amountCell] = words.map((col) => cellsOfRow[col]);
      const amount = readAmount(amountCell, money);
      if ((vendor?.text ?? "").trim() === "" || amount === null) return [];
      const own = words.map((col) => seen(row, col));
      const texts = [title, ...own.map((c) => c.seen)];
      const place = (places.get(texts.join("\u0000")) ?? 0) + 1;
      places.set(texts.join("\u0000"), place);
      const { category, tag } = valueCells(title, cells, row);
      const line = {
        tab: title,
        date: readDate(date),
        amountCents: Math.abs(amount.cents),
        vendor: vendor!.text.trim(),
        category: category.cell.text,
      };
      return [
        {
          ...line,
          rowIndex: row,
          moneyIn: tellMoneyIn({ ...line, showsIn: amount.moneyIn }),
          tag: tag?.cell.text ?? null,
          booking: null,
          on,
          id: fingerprintOf([...texts, String(place)]),
          words: own,
          categoryCol: category.col,
          tagCol: tag?.col ?? null,
          empty: { category: holdsNothing(category.cell), tag: tag !== null && holdsNothing(tag.cell) },
        },
      ];
    });
  });
  return { months: read.map((r, at) => ({ ...tabs[at]!, ...r })), rows };
}

/** What the rule fills, a line at a time in the sheet's order. */
function lineFills({ categories, tags }: RuleFills<BankLine>): LineFill[] {
  const cells = [
    ...categories.map(({ row, category }) => ({
      line: row,
      isEmpty: row.empty.category,
      cell: { column: "Category" as const, col: row.categoryCol, text: category },
    })),
    ...tags.map(({ row, tags: given }) => ({
      line: row,
      isEmpty: row.empty.tag,
      cell: { column: "Tag" as const, col: row.tagCol!, text: given.join(", ") },
    })),
  ].filter((c) => c.isEmpty);
  return [...Map.groupBy(cells, (c) => c.line)].map(([line, own]) => ({ line, cells: own.map((c) => c.cell) }));
}

const COLUMN_LETTER = { Category: "c", Tag: "t" } as const;
const LINE_LETTERS = 7;

/** One cell of a bank line with a value, as the digest names it: letters only. */
function named(line: BankLine, column: "Category" | "Tag", text: string): string {
  const value = column === "Tag" ? splitTags(text).sort().join(", ") : text.trim();
  return `${line.id}${COLUMN_LETTER[column]}${fingerprintOf([value])}`;
}

function heldBy(line: BankLine): string[] {
  return [named(line, "Category", line.category), ...(line.tag === null ? [] : [named(line, "Tag", line.tag)])];
}

function emptyIn({ id, empty }: BankLine): string[] {
  return [
    ...(empty.category ? [`${id}${COLUMN_LETTER.Category}`] : []),
    ...(empty.tag ? [`${id}${COLUMN_LETTER.Tag}`] : []),
  ];
}

/** Whether the cell this name is about still holds nothing. */
export function isStillEmpty({ empty }: PlannedRule, name: string): boolean {
  return empty.has(name.slice(0, LINE_LETTERS + 1));
}

/** The digest's names of the cells one line gets. */
export function namesOf({ line, cells }: LineFill): string[] {
  return cells.map((c) => named(line, c.column, c.text));
}

/** The line a cell's name is about. */
export function lineOfName(name: string): string {
  return name.slice(0, LINE_LETTERS);
}

export function previewOf(planned: PlannedRule): RulePreview {
  const count = (column: "Category" | "Tag") =>
    planned.fills.reduce((n, f) => n + f.cells.filter((c) => c.column === column).length, 0);
  return {
    lines: planned.fills.length,
    categories: count("Category"),
    tags: count("Tag"),
    withheld: planned.withheld,
    digest: [changeDigest(planned), ...planned.fills.flatMap(namesOf)].join("."),
  };
}

/** The change itself and whether its fills are held back: the part of the digest that has to be the same. */
function changeDigest({ change, withheld }: Pick<PlannedRule, "change" | "withheld">): string {
  const { do: act, tab } = change;
  const rule = change.do === "add" ? null : [change.rule.id, change.rule.shows];
  const fields = "fields" in change ? change.fields : null;
  return createHash("sha256")
    .update(JSON.stringify([act, tab, rule, fields, withheld]))
    .digest("hex");
}

/** What the admin confirmed: the change, and the cells it fills by name. */
export interface Confirmed {
  change: string;
  names: ReadonlySet<string>;
}

/** Null when the digest is no preview's. */
export function confirmedIn(digest: unknown): Confirmed | null {
  if (typeof digest !== "string" || !/^[0-9a-f]{64}(\.[a-z]{7}[ct][a-z]{7})*$/.test(digest)) return null;
  const [change = "", ...names] = digest.split(".");
  return { change, names: new Set(names) };
}

/**
 * The plan as confirmed, or null when it does something the admin didn't see. A line one of whose previewed cells holds
 * something else by now isn't in it: somebody is working on that line, so its other cell is left alone too.
 */
export function asConfirmed(planned: PlannedRule, confirmed: Confirmed): PlannedRule | null {
  if (changeDigest(planned) !== confirmed.change) return null;
  if (!planned.fills.every((f) => namesOf(f).every((n) => confirmed.names.has(n)))) return null;
  const previewed = Map.groupBy(confirmed.names, lineOfName);
  const fills = planned.fills.filter((f) => {
    const now = new Set(namesOf(f));
    return previewed.get(f.line.id)!.every((n) => now.has(n) || planned.held.has(n));
  });
  return { ...planned, fills };
}
