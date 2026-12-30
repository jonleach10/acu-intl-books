// The Rules page, as a pure view model: the three lists, the order and the look of their rows, the search, and where each
// rule's panel (rule-form.ts) stands. No DOM types here, so the tests run it on Node.

import type { RuleProblemView } from "../api";
import {
  type AnyRule,
  BANK_TEXT,
  RULE_COLUMNS,
  RULE_LISTS,
  type RuleList,
  ruleName,
  rulesOf,
  type RulesShown,
  type RuleTexts,
} from "./rule-columns";
import {
  busyKeys,
  canOpen,
  hasDraft,
  nameAt,
  newKey,
  ruleKey,
  rulePanel,
  type RulePanelView,
  type RulesState,
  type RuleTask,
  shownIn,
} from "./rule-form";

export const RULES_WORDS = {
  title: "Rules",
  lede: "A rule gives bank lines their Category and tags. Fix one here, and its bank lines come in right from then on.",
  readAgain: "Read Again",
  add: "Add Rule",
  search: "Find a Rule",
  searchHint: "Vendor, bank text or Category",
  showAll: "Show All",
  notSaved: "Not Saved",
  undo: "Undo...",
  turnOff: "Turn Off...",
  tryAgain: "Try Again",
  cancel: "Cancel",
  close: "Close",
} as const;

const LOADING = "Loading rules...";
const SAYS: Record<RuleList, string> = {
  Vendors: "A to Z by vendor. When two rules fit a bank line, the one with the longer bank text decides.",
  Credits: "For payments in with no vendor rule. The order counts: the first rule that fits decides.",
  Tags: "A tag marks bank lines you want to find together.",
};
const EMPTY: Record<RuleList, string> = {
  Vendors: "No vendor rules yet. A vendor rule gives a vendor's bank lines their Category.",
  Credits: "No credit rules yet. A credit rule gives a payment in its Category.",
  Tags: "No tags yet. A tag marks bank lines you want to find together.",
};

/** One cell. `gap`: something is missing. `quiet`: the page's own word where a value would stand. */
export interface RuleCell {
  label: string;
  text: string;
  look: "words" | "gap" | "quiet";
}

export interface RuleRowView {
  /** Two rows can hold one rule twice, so this isn't the rule's key. */
  at: string;
  /** The first row of a letter has it, and a credit rule its place. */
  mark: string | null;
  cells: RuleCell[];
  /** It is turned off: since when, in words. */
  off: string | null;
  /** What a row does that is no rule. */
  says: string | null;
  problems: RuleProblemView[];
  notSaved: boolean;
  /** Its button. `name` tells it from the others' for a screen reader. */
  opens: { key: string; task: RuleTask; label: string; name: string } | null;
  panel: RulePanelView | null;
}

export interface RulesPageView {
  loading: string | null;
  /** Why the rules couldn't be read. */
  problem: string | null;
  /** With it: the problem to report. */
  problemId?: string;
  /** What is wrong beside the rules themselves. */
  problems: RuleProblemView[];
  lists: { list: RuleList; count: number; toFix: string | null; on: boolean }[];
  list: ListView | null;
}

export interface ListView {
  list: RuleList;
  /** What the list is, or what a rule on it would do while there is none. */
  says: string;
  /** The search's text; null on a list with none. */
  search: string | null;
  /** How many rules show, for the eye and for a screen reader. */
  count: string | null;
  /** Null when every rule shows. */
  showsAll: boolean;
  /** The rules on this list that need fixing, with the button that shows only them. */
  toFix: { says: string; button: string } | null;
  heads: string[];
  rows: RuleRowView[];
  /** What no rule covers, under the last one. */
  last: { mark: string; says: string; gives: string } | null;
  /** Nothing fits the search. */
  empty: string | null;
  /** The form of a new rule, and what became of it. */
  adding: RulePanelView | null;
  /** Add Rule. Null while its form is there. */
  add: { key: string; notSaved: boolean } | null;
  /** Panels of rules that aren't on the list, such as one whose adding was undone. */
  loose: { name: string; panel: RulePanelView }[];
}

export function rulesPage(state: RulesState, held: string | null): RulesPageView {
  const { reading, view, failure, problemId } = state;
  const shown = shownIn(state);
  return {
    loading: reading ? LOADING : null,
    problem: failure ?? (view?.state === "unavailable" ? view.message : null),
    problemId: failure === null ? undefined : problemId,
    problems: shown?.problems ?? [],
    lists: RULE_LISTS.map((list) => {
      const rules = shown === null ? [] : rulesOf(shown, list);
      const wrong = rules.filter(needsFixing).length;
      return { list, count: rules.length, toFix: wrong === 0 ? null : `${wrong} to fix`, on: list === state.list };
    }),
    list: shown && listView(state, shown, held),
  };
}

const needsFixing = ({ problems }: AnyRule): boolean => problems.some((p) => p.level === "error");

const counted = (n: number): string => `${n.toLocaleString("en-US")} ${n === 1 ? "rule" : "rules"}`;

function listView(state: RulesState, view: RulesShown, held: string | null): ListView {
  const { list, search, onlyToFix } = state;
  const rules = inOrder(list, rulesOf(view, list));
  const busy = new Set(busyKeys(state, list));
  const fits = (rule: AnyRule): boolean => (onlyToFix ? needsFixing(rule) : list !== "Vendors" || found(rule, search));
  // A rule with a form or a result under it stays, whatever is looked for.
  const onList = rules.filter(({ rule }) => fits(rule) || (rule.id !== null && busy.has(ruleKey(list, rule.id))));
  const wrong = rules.filter(({ rule }) => needsFixing(rule)).length;
  const isLess = onList.length < rules.length;
  const listed = new Set<string>();
  let letter = "";
  const rows = onList.map(({ rule, at }): RuleRowView => {
    const own = list === "Credits" ? String(at + 1) : letterOf(list, rule);
    const mark = own === letter ? null : own;
    letter = own;
    const key = rule.id === null ? null : ruleKey(list, rule.id);
    // Two rows with one ID are one rule to the server, so only the first has the panel.
    const isFirst = key !== null && !listed.has(key);
    if (key !== null) listed.add(key);
    return rowOf(state, { list, rule, at, mark, key }, isFirst ? rulePanel(state, key, held) : null);
  });
  const added = newKey(list);
  const searches = list === "Vendors" && rules.length > 0;
  return {
    list,
    says: rules.length === 0 ? EMPTY[list] : SAYS[list],
    search: searches ? search : null,
    // On a list with no search its tab says how many there are.
    count: isLess ? `${onList.length} of ${counted(rules.length)}` : searches ? counted(rules.length) : null,
    showsAll: !isLess && !onlyToFix,
    toFix:
      wrong === 0 || onlyToFix
        ? null
        : {
            says: `${counted(wrong)} here ${wrong === 1 ? "needs" : "need"} fixing. Until then no run that uses the rules can start.`,
            button: wrong === 1 ? "Show It" : "Show Them",
          },
    heads: RULE_COLUMNS[list].map((c) => c.label),
    rows,
    last:
      list === "Credits" && view.otherCreditsCategory !== null
        ? { mark: String(rules.length + 1), says: "Any other payment in", gives: view.otherCreditsCategory }
        : null,
    empty: rows.length > 0 || rules.length === 0 ? null : `No rule has "${search.trim()}".`,
    adding: rulePanel(state, added, held),
    add: canOpen(state, added) ? { key: added, notSaved: hasDraft(state, added) } : null,
    loose: [...busy].flatMap((key) => {
      if (key === added || listed.has(key)) return [];
      const panel = rulePanel(state, key, held);
      return panel === null ? [] : [{ name: nameAt(state, key), panel }];
    }),
  };
}

const A_TO_Z = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** What a list goes by. A row that is no rule has no vendor, so its bank text stands in. */
const sortedBy = (list: RuleList, shows: RuleTexts): string =>
  (list === "Vendors" ? shows.Vendor || shows[BANK_TEXT] : shows.Tag) ?? "";

/** `at` is the rule's place on its tab, which for a credit rule decides which one wins. */
function inOrder(list: RuleList, rules: readonly AnyRule[]): { rule: AnyRule; at: number }[] {
  const all = rules.map((rule, at) => ({ rule, at }));
  if (list === "Credits") return all;
  const by = (r: AnyRule): string => sortedBy(list, r.shows);
  return all.sort((a, b) => A_TO_Z.compare(by(a.rule), by(b.rule)) || a.at - b.at);
}

/** Without accents and capitals: "Bäckerei" is under B and is found by "backerei". */
const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function letterOf(list: RuleList, { shows }: AnyRule): string {
  const first = plain(sortedBy(list, shows)).trim().charAt(0).toUpperCase();
  return /[A-Z]/.test(first) ? first : "#";
}

function found({ shows }: AnyRule, search: string): boolean {
  const words = plain(search).trim();
  const texts: RuleTexts = shows;
  return RULE_COLUMNS.Vendors.some((c) => plain(texts[c.column] ?? "").includes(words));
}

interface RowOf {
  list: RuleList;
  rule: AnyRule;
  at: number;
  mark: string | null;
  key: string | null;
}

function rowOf(state: RulesState, { list, rule, at, mark, key }: RowOf, panel: RulePanelView | null): RuleRowView {
  const shows: RuleTexts = rule.shows;
  const says = "says" in rule ? rule.says : null;
  const task: RuleTask = rule.on ? "edit" : "turn on";
  const label = rule.on ? "Edit" : "Turn On";
  // A row that only carries a flag has nothing here to change, but it may stand in a rule's way while it is off.
  const opens = key !== null && canOpen(state, key) && (says === null || !rule.on);
  return {
    at: `${list}-${at}`,
    mark,
    cells: RULE_COLUMNS[list].map(({ column, label: head }) => cellOf(rule, column, head)),
    off: rule.on ? null : rule.turnedOffOn === null ? "Turned off" : `Turned off on ${rule.turnedOffOn}`,
    says,
    problems: rule.problems,
    notSaved: key !== null && panel?.form == null && hasDraft(state, key),
    opens: opens ? { key, task, label, name: `${label} ${ruleName(list, shows)}` } : null,
    panel,
  };
}

function cellOf(rule: AnyRule, column: string, label: string): RuleCell {
  const shows: RuleTexts = rule.shows;
  const text = shows[column] ?? "";
  if (text !== "") return { label, text, look: "words" };
  const isRule = rule.on && !("says" in rule && rule.says !== null);
  // A vendor rule with neither Category leaves its lines without one.
  if (column === "Category" && isRule && !shows["Credit category"]) return { label, text: "No Category", look: "gap" };
  if (column === "Months") return { label, text: "Every month", look: "quiet" };
  if (column === "Vendor rule") return { label, text: "Put on by hand", look: "quiet" };
  return { label, text: "", look: "words" };
}
