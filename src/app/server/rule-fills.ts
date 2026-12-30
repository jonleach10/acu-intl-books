// What a vendor rule filled after the click that wrote it, by the log alone. Filling a rule's bank lines can fail with the
// rule in. The admin then presses Try Again, or opens the rule and saves it as it is, and the rest is filled by an action of
// its own. Undoing the rule takes that back too, so one undo is enough however many clicks it took.
//
// - Only the admin's own clicks count, never a run: a run that fills by the rule has an undo of its own.
// - They count up to the next click that wrote the same rule, or any tag, and still stands: what came after that may be that
//   one's, and is left to its own undo. A rule whose tags alone were written takes back no line's Category.
// - An action that did anything else than fill or propose by the rule isn't one of these.

import type { LogChange, LogGroups, LogRun } from "../../shared/log/read";
import { sameName } from "../../shared/rules/match";
import { TAGS_TAB, VENDORS_TAB } from "../../shared/rules/tabs";
import type { UndoPlan } from "../../shared/undo/plan";

/** As both writers of a rule put it (`whyOf`): "The admin added the vendor rule: EXAMPLE CAFE". */
const WROTE = /^The admin (?:added|changed|turned off|turned on) the vendor rule: (.*)$/;
/** As `fillLines` and `propose` write it: "Category from the vendor rule: EXAMPLE CAFE". */
const FILLED = /^(?:Category|Tag|Category and Tag) from the vendor rule: (.*)$|^Proposed by the vendor rule: (.*)$/;

/** What later clicks filled by a vendor rule. */
export interface LaterFills {
  /** The change that wrote the rule. */
  rule: LogChange;
  /** Those that aren't undone. */
  filled: LogChange[];
  /** The cells of all of them, undone or not, as the log's targets have them. */
  cells: ReadonlySet<string>;
}

/** What later clicks filled by the vendor rule that the action of `change` wrote; null when it wrote none. */
export function filledSince(change: LogChange, { runs }: LogGroups): LaterFills | null {
  const at = runs.findIndex((r) => r.id === change.run);
  const rule = runs[at]?.kind === "single action" ? runs[at].changes.find((c) => ruleWritten(c) !== null) : undefined;
  const name = rule && ruleWritten(rule);
  // The log cuts a bank reference to "…", and two rules can then read alike.
  if (!rule || !name || name.includes("…")) return null;
  const isTheRule = (other: string | null): boolean => other !== null && sameName(other, name);
  const later = runs.slice(at + 1);
  const isBoundary = (c: LogChange): boolean =>
    !c.undoneWhole && c.rows.some((r) => r.undoes === "") && (isTheRule(ruleWritten(c)) || writesOn(c, TAGS_TAB));
  const next = later.findIndex((r) => r.changes.some(isBoundary));
  const onlyFills = (r: LogRun): boolean =>
    r.kind === "single action" && r.changes.every((c) => isTheRule(filledBy(c)));
  // A click that wrote the rule's tags alone gave no line its Category.
  const isIts = (c: LogChange): boolean => writesOn(rule, VENDORS_TAB) || !c.why.startsWith("Category");
  const fills = later
    .slice(0, next === -1 ? undefined : next)
    .filter(onlyFills)
    .flatMap((r) => r.changes.filter(isIts));
  return { rule, filled: fills.filter((c) => !c.undoneWhole), cells: new Set(fills.flatMap(cellsOf)) };
}

const cellsOf = (c: LogChange): string[] => c.targets.flatMap((t) => (t.kind === "cell" ? [t.key] : []));

const writesOn = (c: LogChange, ...tabs: string[]): boolean =>
  c.targets.some((t) => t.kind === "cell" && t.where === "Tool spreadsheet" && tabs.includes(t.tab));

/**
 * The Run IDs of the clicks that only filled lines or proposed by a rule. No line of one rests on another, so each is
 * undone or kept for itself: a line somebody changed since keeps none of the others.
 */
export function onlyFilling({ runs }: LogGroups): Set<string> {
  const fills = runs.filter((r) => r.kind === "single action" && r.changes.every((c) => filledBy(c) !== null));
  return new Set(fills.map((r) => r.id));
}

/**
 * What an undo of the rule and of its later fills keeps, without the lines the rule's own click didn't get to and a later
 * click filled. The log has a row for such a line from both, and only the later one says what became of it.
 */
export function keptOf({ kept }: Pick<UndoPlan, "kept">, { filled, cells }: LaterFills): UndoPlan["kept"] {
  const later = new Set(filled.map((c) => c.id));
  return kept.filter(({ change }) => {
    const own = cellsOf(change);
    return later.has(change.id) || own.length === 0 || !own.every((key) => cells.has(key));
  });
}

/** The bank text of the vendor rule a change wrote, or whose tags it did; null for any other change. */
function ruleWritten(change: LogChange): string | null {
  return writesOn(change, VENDORS_TAB, TAGS_TAB) ? (WROTE.exec(change.why)?.[1] ?? null) : null;
}

/** The bank text of the vendor rule a change filled a line by, or proposed for one; null for any other change. */
function filledBy({ why }: LogChange): string | null {
  const [, filled, proposed] = FILLED.exec(why) ?? [];
  return filled ?? proposed ?? null;
}
