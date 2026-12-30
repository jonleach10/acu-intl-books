// The one-time import of the alias file's rules into the empty Vendors, Credits and Tags tabs (--import-rules). Pure: the
// tabs' cells in, the writes out. Everything is checked before anything is written: what the rules reader would refuse on
// the tabs afterwards stops the import, so the app never meets rules it can't load.
//
// A report and a console get a rule's row or its place in the file, never the text of one that holds a bank reference:
// rulesFromAliasTable cuts it or leaves it out.

import type { CalendarDate } from "../../shared/dates";
import { type ImportedRules, rulesFromAliasTable } from "../../shared/rules/import";
import { readRules } from "../../shared/rules/read";
import {
  CREDITS_HEADERS,
  CREDITS_TAB,
  TAGS_HEADERS,
  TAGS_TAB,
  VENDORS_HEADERS,
  VENDORS_TAB,
} from "../../shared/rules/tabs";
import { scrubBankIds } from "../../shared/bank-ids";
import { mayHoldBankId } from "../../shared/rules/text-check";
import { CATEGORIES_TAB, readCategories } from "../../shared/settings";
import type { CellInfo, CellWrite } from "../../shared/sheet-cells";
import { type AliasTable, allCategories, parseAliasTable } from "../import-bank-statement/aliases";
import { emptyTab, firstFilledRow, withWrites } from "./empty-tab";

type Cells = readonly (readonly CellInfo[])[];

/** The alias file's rules, and the day a rule that is cut is turned off on. */
export interface RulesSource {
  table: AliasTable;
  today: CalendarDate;
}

export interface RulesImport extends Pick<ImportedRules, "cut" | "leftOut" | "orderMatters"> {
  /** How many rules each tab got. */
  vendors: number;
  credits: number;
  tags: number;
  /** Why nothing was imported, or null. */
  note: string | null;
  warnings: string[];
}

export interface RulesPlan {
  result: RulesImport;
  /** Each tab's cells, in the tabs' order. Empty when there is nothing to import. */
  writes: { tab: string; writes: CellWrite[] }[];
  /** The alias file's Category for a payment in that no rule decides, for a blank Other credits category. */
  otherCreditsCategory: string;
  /** What stopped the import, each a sentence. */
  problems: string[];
}

export const ALREADY_RULES = "The rule tabs already have rules; nothing imported.";
const NO_CATEGORIES = `The ${CATEGORIES_TAB} tab is empty, so the rules' Categories weren't checked.`;
const RULE_TABS = [
  { tab: VENDORS_TAB, headers: VENDORS_HEADERS, key: "vendors" },
  { tab: CREDITS_TAB, headers: CREDITS_HEADERS, key: "credits" },
  { tab: TAGS_TAB, headers: TAGS_HEADERS, key: "tags" },
] as const;

const normalise = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The alias file's rules from its text. What is wrong with it is told by its place only: the parsers' own words quote the
 * file, which may hold a bank reference, and this goes to the console.
 */
export function aliasTableFrom(text: string): AliasTable {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("The alias file isn't valid JSON. Correct it, then run again.");
  }
  let place: string | undefined;
  try {
    return parseAliasTable(json);
  } catch (err) {
    place = /^[a-zA-Z]+(?:\[\d+\]|\.[a-zA-Z]+)*(?=:)/.exec(err instanceof Error ? err.message : "")?.[0];
  }
  // Out here, so the parser's error isn't this one's cause: a console would print that too.
  const at = place === undefined ? "" : ` at ${place} (its lists count from 0)`;
  throw new Error(`The alias file has a mistake${at}. Correct it, then run again.`);
}

export function nothingImported(note: string | null = null): RulesPlan {
  return {
    result: { vendors: 0, credits: 0, tags: 0, cut: [], leftOut: [], orderMatters: [], note, warnings: [] },
    writes: [],
    otherCreditsCategory: "",
    problems: [],
  };
}

/**
 * `cells`: a tab as it is now, [] for one not made yet. `categories`: the Categories tab as this run leaves it.
 * `otherCredits`: Settings' Other credits category as it is now, "" while it is blank.
 */
export function planRules(
  source: RulesSource,
  cells: (tab: string) => Cells,
  categories: Cells,
  otherCredits: string,
): RulesPlan {
  const rooms = RULE_TABS.map(({ tab, headers }) => emptyTab<string>(cells(tab), headers));
  const full = RULE_TABS.flatMap(({ tab, headers }, i) => (rooms[i] === null ? [{ tab, headers }] : []));
  if (full.length > 0) {
    // A header that can't be read is a problem of its own, which the run tells for every tab.
    const filled = full.map(({ tab, headers }) => ({ tab, row: firstFilledRow(cells(tab), headers) }));
    const unread = filled.find((f) => f.row === null);
    if (unread) return nothingImported(`The ${unread.tab} tab's header can't be read; nothing imported.`);
    return nothingImported(`${ALREADY_RULES} ${filled.map((f) => `${f.tab} row ${f.row} isn't empty.`).join(" ")}`);
  }

  const read = readCategories(categories);
  const stopped = (problems: string[]): RulesPlan => ({ ...nothingImported("Nothing was imported."), problems });
  const wrong = read.problems.map((p) =>
    scrubBankIds(`${p.row === null ? "" : `${CATEGORIES_TAB} tab: `}${p.message}`),
  );
  if (wrong.length > 0) return stopped(wrong);
  if (otherCredits === "" && mayHoldBankId(source.table.creditDefault ?? "")) {
    return stopped(["The alias file's creditDefault holds a bank reference. Take it out, then run again."]);
  }

  // The tab's own spelling, since the rules reader takes a Category only by its exact name.
  const spelling = new Map(read.categories.map((c) => [normalise(c.name), c.name]));
  const spelled = <T extends string | null | undefined>(name: T): T =>
    (typeof name === "string" ? (spelling.get(normalise(name)) ?? name) : name) as T;
  const unknown = allCategories(source.table).filter((c) => !spelling.has(normalise(c)));
  if (read.categories.length > 0 && unknown.length > 0) {
    const names = unknown.map((c) => (mayHoldBankId(c) ? "one that holds a bank reference" : JSON.stringify(c)));
    return stopped([`The alias file names Categories that aren't on the ${CATEGORIES_TAB} tab: ${names.join(", ")}.`]);
  }
  const table: AliasTable = {
    ...source.table,
    vendors: source.table.vendors.map((v) => ({
      ...v,
      ...(v.category === undefined ? {} : { category: spelled(v.category) }),
      ...(v.creditCategory === undefined ? {} : { creditCategory: spelled(v.creditCategory) }),
    })),
    credits: source.table.credits.map((c) => ({ ...c, category: spelled(c.category) })),
    creditDefault: spelled(source.table.creditDefault),
  };

  const rules = rulesFromAliasTable(table, source.today);
  const writes = RULE_TABS.map(({ tab, headers, key }, i) => {
    const { firstRow, columns } = rooms[i]!;
    const cellsOf = rules[key].flatMap((row, n) =>
      row.flatMap((text, c): CellWrite[] =>
        text === "" ? [] : [{ row: firstRow + n, col: columns[headers[c]!]!, value: { kind: "text", text } }],
      ),
    );
    return { tab, writes: cellsOf };
  });

  const after = (n: number): CellInfo[][] =>
    withWrites(cells(RULE_TABS[n]!.tab), RULE_TABS[n]!.headers, writes[n]!.writes);
  const book = readRules({ vendors: after(0), credits: after(1), tags: after(2) }, read.categories, {
    otherCreditsCategory: otherCredits || rules.otherCreditsCategory,
  });
  const told = (level: "error" | "warning"): string[] =>
    book.problems.filter((p) => p.level === level && p.tab !== CATEGORIES_TAB).map((p) => scrubBankIds(p.message));
  const refused = told("error");
  if (refused.length > 0) return stopped(refused);

  const takenBy = (r: { takenBy?: number }) =>
    r.takenBy === undefined ? {} : { takenBy: r.takenBy + shift(VENDORS_TAB) };
  return {
    result: {
      vendors: rules.vendors.length,
      credits: rules.credits.length,
      tags: rules.tags.length,
      // By the rows the tabs have, wherever their headers are.
      cut: rules.cut.map((c) => ({ ...c, row: c.row + shift(c.tab), ...takenBy(c) })),
      leftOut: rules.leftOut.map((l) => ({ ...l, ...takenBy(l) })),
      orderMatters: rules.orderMatters.map((o) => ({
        shorterRow: o.shorterRow + shift(VENDORS_TAB),
        longerRow: o.longerRow + shift(VENDORS_TAB),
      })),
      note: null,
      // Such as a Category that is turned off, so the rule gives nothing.
      warnings: [...(read.categories.length === 0 ? [NO_CATEGORIES] : []), ...told("warning")],
    },
    writes,
    otherCreditsCategory: rules.otherCreditsCategory,
    problems: [],
  };

  /** How much further down than row 2 a tab's first rule goes. */
  function shift(tab: string): number {
    return rooms[RULE_TABS.findIndex((t) => t.tab === tab)]!.firstRow - 1;
  }
}
