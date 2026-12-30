// Reads the rule tabs: Vendors, Credits and Tags into today's AliasTable, so every reader of rules
// works unchanged, with every row kept for the app's lists and each problem naming its tab and row. Pure: it
// takes the tabs' cells as readCells returns them.
//
// Vendor rules are ordered longest Bank text first, so the most specific rule wins whatever the row
// order; resolveAlias stays first-match. Credit rules keep row order. A turned-off rule, and a row with an
// error, are left out of the table, as is a row that only carries a flag for its bank text. A Category that is turned
// off is a warning, and the rule stays. It fills nothing for it: a payment in it decides gets no Category, not the
// next rule's (null in the table). While the Categories tab is empty, Categories aren't checked.

import { scrubBankIds } from "../bank-ids";
import { type CalendarDate, MONTH_NAMES } from "../dates";
import { type CategoryEntry, readDateCell } from "../settings";
import { type CellInfo, findHeader } from "../sheet-cells";
import {
  type AliasTable,
  type CreditRule,
  normaliseName,
  type TagRule,
  type VendorAlias,
} from "../../tools/import-bank-statement/aliases";
import { CREDITS_HEADERS, CREDITS_TAB, TAGS_HEADERS, TAGS_TAB, VENDORS_HEADERS, VENDORS_TAB } from "./tabs";
import { ruleTextProblem } from "./text-check";

export type Cells = readonly (readonly CellInfo[])[];

/** The three rule tabs' cells. */
export interface RuleTabs {
  vendors: Cells;
  credits: Cells;
  tags: Cells;
}

/** Each rule tab's columns, by its title. */
export interface RuleColumns {
  [VENDORS_TAB]: (typeof VENDORS_HEADERS)[number];
  [CREDITS_TAB]: (typeof CREDITS_HEADERS)[number];
  [TAGS_TAB]: (typeof TAGS_HEADERS)[number];
}
export type RuleTab = keyof RuleColumns;

export const RULE_HEADERS: { readonly [T in RuleTab]: readonly RuleColumns[T][] } = {
  [VENDORS_TAB]: VENDORS_HEADERS,
  [CREDITS_TAB]: CREDITS_HEADERS,
  [TAGS_TAB]: TAGS_HEADERS,
};

/** Where RuleTabs holds each tab's cells. */
export const GRID = { [VENDORS_TAB]: "vendors", [CREDITS_TAB]: "credits", [TAGS_TAB]: "tags" } as const;

/** The Settings the rules need: the Category a credit gets when no rule claims it. */
export interface RuleSettings {
  otherCreditsCategory: string;
}

interface RowBase {
  /** 1-based, as the sheet shows it. */
  row: number;
  /** What makes the row unique on its tab, normalised: rows are found by it, never by row number. */
  key: string;
  /** Null while the rule is on. */
  turnedOffOn: CalendarDate | null;
}

export interface VendorRuleRow extends RowBase {
  tab: typeof VENDORS_TAB;
  match: string;
  /** Blank on a row that only carries a flag. */
  vendor: string;
  category: string | null;
  creditCategory: string | null;
  neverSendToClaude: boolean;
  dontOfferAgain: boolean;
}

export interface CreditRuleRow extends RowBase {
  tab: typeof CREDITS_TAB;
  counterparty: string | null;
  text: string | null;
  category: string;
}

export interface TagRuleRow extends RowBase {
  tab: typeof TAGS_TAB;
  tag: string;
  /** A Bank text starts with from Vendors, or null for a tag with no vendor rule. */
  vendorRule: string | null;
  /** Null for every month. */
  months: number[] | null;
}

export type RuleRow = VendorRuleRow | CreditRuleRow | TagRuleRow;

/** Something wrong in the rules. An error stops a CLI run that uses rules; a warning doesn't. */
export interface RuleProblem {
  level: "error" | "warning";
  tab: typeof VENDORS_TAB | typeof CREDITS_TAB | typeof TAGS_TAB | "Categories" | "Settings";
  /** 1-based; null for the tab as a whole or a setting. */
  row: number | null;
  /** A sentence naming the tab and row. It never repeats a bank identifier. */
  message: string;
}

export interface RuleBook {
  /** The rules that are on and read without an error, as every reader of rules takes them. */
  table: AliasTable;
  /** Every readable row, on and off, in tab order: Vendors, Credits, Tags. */
  rows: RuleRow[];
  problems: RuleProblem[];
}

/** A Category's side, as the admin reads it. */
export const ONLY_FOR = { debit: "payments out", credit: "payments in" } as const;

const YES = (text: string): boolean | null => (text === "" ? false : text.toLowerCase() === "yes" ? true : null);

/**
 * A cell's text in quotes, for a problem. Scrubbed first: in quotes a line break is a backslash and an n, and a bank
 * identifier typed over two lines no longer looks like one.
 */
const quoted = (text: string): string => JSON.stringify(scrubBankIds(text));

/**
 * What makes a row unique on its tab, from its cells' text: case and spaces don't count. Null for a row without it: a
 * Vendors row with no bank text, a Credits row with both texts or neither, a Tags row with no tag.
 */
export function ruleKey<T extends RuleTab>(tab: T, get: (header: RuleColumns[T]) => string): string | null {
  const at = get as (header: string) => string;
  const name = (header: string): string => normaliseName(at(header));
  if (tab === VENDORS_TAB) return name("Bank text starts with") || null;
  if (tab === TAGS_TAB) return name("Tag") === "" ? null : `${name("Tag")}|${name("Vendor rule")}`;
  const [counterparty, text] = [name("Counterparty starts with"), name("Text contains")];
  if ((counterparty === "") === (text === "")) return null;
  return counterparty !== "" ? `counterparty starts with: ${counterparty}` : `text contains: ${text}`;
}

/** Whether a Vendors row, by its cells' text, only carries a flag for its bank text: it is no rule. */
export function isFlagOnly(get: (header: RuleColumns[typeof VENDORS_TAB]) => string): boolean {
  return (
    get("Vendor") === "" &&
    get("Category") === "" &&
    get("Credit category") === "" &&
    (YES(get("Never send to Claude")) === true || YES(get("Don't offer again")) === true)
  );
}

export function readRules(tabs: RuleTabs, categories: readonly CategoryEntry[], settings: RuleSettings): RuleBook {
  const problems: RuleProblem[] = [];
  const rows: RuleRow[] = [];

  // The Category check (skipped, with one warning, while the Categories tab is empty).
  const byName = new Map(categories.map((c) => [c.name, c]));
  if (categories.length === 0)
    problems.push({
      level: "warning",
      tab: "Categories",
      row: null,
      message: "The Categories tab is empty, so rule Categories are checked against the Template dropdown only.",
    });
  /** The Category to keep in the table: null when it is turned off (a warning) or wrong (an error). */
  const checkCategory = (
    name: string,
    use: "debit" | "credit",
    label: string,
    report: (level: RuleProblem["level"], message: string) => void,
  ): { keep: string | null; ok: boolean } => {
    if (categories.length === 0) return { keep: name, ok: true };
    const found = byName.get(name);
    const shown = quoted(name);
    if (!found) {
      report("error", `${label} ${shown} isn't on the Categories tab.`);
      return { keep: null, ok: false };
    }
    if (found.usedFor !== "both" && found.usedFor !== use) {
      report("error", `${label} ${shown} is for ${ONLY_FOR[found.usedFor]} only.`);
      return { keep: null, ok: false };
    }
    if (found.turnedOffOn !== null) {
      report("warning", `${label} ${shown} is turned off, so the rule fills nothing for it.`);
      return { keep: null, ok: true };
    }
    return { keep: name, ok: true };
  };

  const vendors = readTab(VENDORS_TAB, VENDORS_HEADERS, tabs.vendors, problems);
  const credits = readTab(CREDITS_TAB, CREDITS_HEADERS, tabs.credits, problems);
  const tagRows = readTab(TAGS_TAB, TAGS_HEADERS, tabs.tags, problems);

  // Vendors.
  const vendorKeys = new Set(vendors.map((r) => ruleKey(VENDORS_TAB, r.get)));
  const activeVendors: { alias: VendorAlias; row: number }[] = [];
  const vendorSeen = new Map<string, { row: number; match: string }>();
  for (const r of vendors) {
    const match = r.get("Bank text starts with");
    const key = ruleKey(VENDORS_TAB, r.get);
    if (key === null) {
      r.error(`${VENDORS_TAB} row ${r.row} has no Bank text starts with: Fill it in or clear the row.`);
      continue;
    }
    if (!r.noBankIds(["Bank text starts with", "Vendor", "Category", "Credit category"])) continue;
    const name = `${VENDORS_TAB} row ${r.row}, ${match}`;
    const earlier = vendorSeen.get(key);
    if (earlier !== undefined) {
      r.error(`${VENDORS_TAB} rows ${earlier.row} and ${r.row} both start with ${earlier.match}: Keep one.`);
      continue;
    }
    vendorSeen.set(key, { row: r.row, match });
    let ok = true;
    const vendor = r.get("Vendor");
    // A row that only says "don't offer again" or "never send to Claude": kept in rows, never a rule in the table.
    const flagOnly = isFlagOnly(r.get);
    if (vendor === "" && !flagOnly) {
      r.error(`${name}: Fill in its Vendor.`);
      ok = false;
    }
    const flags = (["Never send to Claude", "Don't offer again"] as const).map((h) => {
      const flag = YES(r.get(h));
      if (flag === null) {
        r.error(`${name}: ${h} ${quoted(r.get(h))} isn't Yes or blank.`);
        ok = false;
      }
      return flag ?? false;
    });
    const off = r.date(name);
    if (off === "unreadable") ok = false;
    const report = (level: RuleProblem["level"], message: string): void => r.problem(level, `${name}: ${message}`);
    const debit = r.get("Category");
    const credit = r.get("Credit category");
    const debitCheck = debit === "" ? { keep: null, ok: true } : checkCategory(debit, "debit", "Category", report);
    const creditCheck =
      credit === "" ? { keep: null, ok: true } : checkCategory(credit, "credit", "Credit category", report);
    ok = ok && debitCheck.ok && creditCheck.ok;
    if (off === "unreadable") continue;
    rows.push({
      tab: VENDORS_TAB,
      row: r.row,
      key,
      turnedOffOn: off,
      match,
      vendor,
      category: debit === "" ? null : debit,
      creditCategory: credit === "" ? null : credit,
      neverSendToClaude: flags[0]!,
      dontOfferAgain: flags[1]!,
    });
    if (!ok || off !== null || flagOnly) continue;
    const alias: VendorAlias = { match, vendor };
    if (debitCheck.keep !== null) alias.category = debitCheck.keep;
    if (credit !== "") alias.creditCategory = creditCheck.keep;
    activeVendors.push({ alias, row: r.row });
  }

  // Credits.
  const tableCredits: CreditRule[] = [];
  const creditSeen = new Map<string, number>();
  for (const r of credits) {
    const counterparty = r.get("Counterparty starts with");
    const text = r.get("Text contains");
    const key = ruleKey(CREDITS_TAB, r.get);
    if (key === null) {
      r.error(`${CREDITS_TAB} row ${r.row}: Fill in Counterparty starts with or Text contains, not both.`);
      continue;
    }
    if (!r.noBankIds(["Counterparty starts with", "Text contains", "Category"])) continue;
    const name = `${CREDITS_TAB} row ${r.row}, ${counterparty || text}`;
    const earlier = creditSeen.get(key);
    if (earlier !== undefined) {
      r.error(`${CREDITS_TAB} rows ${earlier} and ${r.row} are the same rule: Keep one.`);
      continue;
    }
    creditSeen.set(key, r.row);
    const category = r.get("Category");
    const off = r.date(name);
    if (category === "") {
      r.error(`${name}: Fill in its Category.`);
      continue;
    }
    if (off === "unreadable") continue;
    const check = checkCategory(category, "credit", "Category", (level, message) =>
      r.problem(level, `${name}: ${message}`),
    );
    rows.push({
      tab: CREDITS_TAB,
      row: r.row,
      key,
      turnedOffOn: off,
      counterparty: counterparty === "" ? null : counterparty,
      text: text === "" ? null : text,
      category,
    });
    if (off !== null || !check.ok) continue;
    tableCredits.push(counterparty !== "" ? { counterparty, category: check.keep } : { text, category: check.keep });
  }

  // Tags.
  const allowed: string[] = [];
  const vendorTags = new Map<string, TagRule[]>();
  const tagSeen = new Map<string, number>();
  for (const r of tagRows) {
    const tag = r.get("Tag");
    const vendorRule = r.get("Vendor rule");
    const key = ruleKey(TAGS_TAB, r.get);
    if (key === null) {
      r.error(`${TAGS_TAB} row ${r.row} has no Tag: Fill it in or clear the row.`);
      continue;
    }
    if (!r.noBankIds(["Tag", "Vendor rule"])) continue;
    if (tag.includes(",")) {
      r.error(`${TAGS_TAB} row ${r.row}: A tag can't hold a comma, because a row's tags are joined with commas.`);
      continue;
    }
    const name = `${TAGS_TAB} row ${r.row}, ${tag}`;
    const earlier = tagSeen.get(key);
    if (earlier !== undefined) {
      r.error(`${TAGS_TAB} rows ${earlier} and ${r.row} are the same tag and vendor rule: Keep one.`);
      continue;
    }
    tagSeen.set(key, r.row);
    const named = vendorRule === "" || vendorKeys.has(normaliseName(vendorRule));
    if (!named) r.error(`${name}: Vendor rule ${vendorRule} isn't a Bank text starts with on the ${VENDORS_TAB} tab.`);
    const monthsText = r.get("Months");
    const months = monthsText === "" ? null : readMonths(monthsText);
    if (months === "unreadable") {
      r.error(`${name}: Months ${quoted(monthsText)} isn't month names or numbers 1 to 12, separated by commas.`);
      continue;
    }
    const off = r.date(name);
    if (off === "unreadable") continue;
    rows.push({
      tab: TAGS_TAB,
      row: r.row,
      key,
      turnedOffOn: off,
      tag,
      vendorRule: vendorRule === "" ? null : vendorRule,
      months,
    });
    if (!named || off !== null) continue;
    if (!allowed.includes(tag)) allowed.push(tag);
    if (vendorRule !== "") {
      const list = vendorTags.get(normaliseName(vendorRule)) ?? [];
      list.push(months === null ? { tag } : { tag, months });
      vendorTags.set(normaliseName(vendorRule), list);
    }
  }

  // Other credits category (Settings).
  const other = checkCategory(
    settings.otherCreditsCategory,
    "credit",
    "Other credits category",
    (level, message) => void problems.push({ level, tab: "Settings", row: null, message }),
  );

  // Longest Bank text first; a stable sort keeps rules of one length in row order.
  const tableVendors = activeVendors
    .map(({ alias }) => {
      const tags = vendorTags.get(normaliseName(alias.match));
      return tags ? { ...alias, tags } : alias;
    })
    .sort((a, b) => normaliseName(b.match).length - normaliseName(a.match).length);
  const table: AliasTable = { vendors: tableVendors, credits: tableCredits, creditDefault: other.keep };
  if (other.ok && other.keep === null) table.creditDefaultTurnedOff = settings.otherCreditsCategory;
  if (allowed.length > 0) table.tags = allowed;
  // Problems in tab order: the tab's rows were read one tab at a time, then Settings.
  return { table, rows, problems: sortProblems(problems) };
}

const TAB_ORDER: RuleProblem["tab"][] = ["Categories", VENDORS_TAB, CREDITS_TAB, TAGS_TAB, "Settings"];

function sortProblems(problems: RuleProblem[]): RuleProblem[] {
  return problems
    .map((p, i) => ({ p, i }))
    .sort((a, b) => TAB_ORDER.indexOf(a.p.tab) - TAB_ORDER.indexOf(b.p.tab) || a.i - b.i)
    .map(({ p }) => p);
}

/** One non-empty row of a rule tab, its cells by header, and the ways it reports a problem. */
interface TabRow<H extends string> {
  row: number;
  /** The cell's text, trimmed. */
  get: (header: H) => string;
  error: (message: string) => void;
  problem: (level: RuleProblem["level"], message: string) => void;
  /** Turned off on, or "unreadable" after reporting it. */
  date: (name: string) => CalendarDate | null | "unreadable";
  /** False, after reporting each field, when any of them holds a bank identifier. */
  noBankIds: (headers: readonly H[]) => boolean;
}

function readTab<H extends string>(
  tab: RuleProblem["tab"],
  headers: readonly H[],
  cells: Cells,
  problems: RuleProblem[],
): TabRow<H>[] {
  let header;
  try {
    header = findHeader(
      cells.map((r) => r.map((c) => c.text)),
      headers,
    );
  } catch {
    const names = `${headers.slice(0, -1).join(", ")} and ${headers.at(-1)}`;
    problems.push({
      level: "error",
      tab,
      row: null,
      message: `The ${tab} tab has no header row with ${names} in its first 10 rows.`,
    });
    return [];
  }
  const out: TabRow<H>[] = [];
  for (let i = header.rowIndex + 1; i < cells.length; i++) {
    const row = i + 1;
    const at = (h: H): CellInfo | undefined => cells[i]![header.columns[h]!];
    const get = (h: H): string => (at(h)?.text ?? "").trim();
    if (headers.every((h) => get(h) === "")) continue;
    const problem = (level: RuleProblem["level"], message: string): void =>
      void problems.push({ level, tab, row, message: scrubBankIds(message) });
    const error = (message: string): void => problem("error", message);
    out.push({
      row,
      get,
      error,
      problem,
      date: (name) => {
        const off = readDateCell(at("Turned off on" as H));
        if (off === "unreadable")
          error(`${name}: Turned off on ${quoted(get("Turned off on" as H))} isn't a date written DD.MM.YYYY.`);
        return off;
      },
      noBankIds: (fields) => {
        const bad = fields.filter((h) => ruleTextProblem(get(h)) !== null);
        for (const h of bad) error(`${tab} row ${row}, ${h}: ${ruleTextProblem(get(h))}`);
        return bad.length === 0;
      },
    });
  }
  return out;
}

/** Months as a person writes them: names (three letters or more) or numbers 1 to 12, separated by commas. */
export function readMonths(text: string): number[] | "unreadable" {
  const months: number[] = [];
  for (const part of text.split(",").map((p) => p.trim().toLowerCase())) {
    const n = /^\d{1,2}$/.test(part) ? Number(part) : null;
    const byName = part.length >= 3 ? MONTH_NAMES.findIndex((m) => m.toLowerCase().startsWith(part)) + 1 || null : null;
    const month = n ?? byName;
    if (month === null || month < 1 || month > 12) return "unreadable";
    months.push(month);
  }
  return months;
}

/** Months as the app and the one-time import write them, once each in the year's order: "Sep, Oct". */
export function monthsText(months: Iterable<number>): string {
  const inOrder = [...new Set(months)].sort((a, b) => a - b);
  return inOrder.map((m) => MONTH_NAMES[m - 1]!.slice(0, 3)).join(", ");
}
