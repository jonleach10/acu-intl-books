// What taking a rule offer changes on the rule tabs, as the changes an admin could make one by one (edit.ts). Pure.
//
// A vendor rule's tags are rows of their own on the Tags tab, so an offer that sets tags is more than one change. Each is
// planned on top of the ones before it.

import type { RuleChange, RulesNow } from "./edit";
import { sameName, type VendorRule } from "./match";
import type { RuleOffer } from "./offer";
import { GRID, monthsText, type RuleTab } from "./read";
import { type RuleLine, ruleLines } from "./rows";
import { TAGS_TAB, VENDORS_TAB } from "./tabs";

const MATCH = "Bank text starts with";
const OFF = "Turned off on";
const FLAG = "Don't offer again";
const NEVER_SEND = "Never send to Claude";

/** The changes that take the offer, the vendor rule's own first. `now` is what the offer was worked out from. */
export function changesToTake(now: RulesNow, { kind, rule, sets }: Pick<RuleOffer, "kind" | "rule" | "sets">) {
  const fields = {
    ...(sets.includes("category") && { Category: rule.category ?? "" }),
    ...(sets.includes("creditCategory") && { "Credit category": rule.creditCategory ?? "" }),
  };
  const tags = sets.includes("tags") ? tagChanges(now, rule) : [];
  if (kind === "add") {
    const add = {
      do: "add",
      tab: VENDORS_TAB,
      fields: { [MATCH]: rule.match, Vendor: rule.vendor, ...fields },
    } as const;
    return [add, ...tags] satisfies RuleChange[];
  }
  const own = linesOf(now, VENDORS_TAB).filter((l) => sameName(l.cells[MATCH].text, rule.match));
  const edits = Object.keys(fields).length === 0 ? [] : own;
  return [...edits.map((l) => ({ do: "edit", tab: VENDORS_TAB, rule: refOf(l), fields }) as const), ...tags];
}

/** The Tags rows that then give the rule just its tags: a new row, other months, one turned on again or one turned off. */
function tagChanges(now: RulesNow, { match, tags = [] }: VendorRule): RuleChange[] {
  const own = linesOf(now, TAGS_TAB).filter((l) => sameName(l.cells["Vendor rule"].text, match));
  const wanted = tags.flatMap(({ tag, months }): RuleChange[] => {
    const Months = monthsText(months ?? []);
    const line = own.find((l) => sameName(l.cells.Tag.text, tag));
    if (line === undefined) return [{ do: "add", tab: TAGS_TAB, fields: { Tag: tag, "Vendor rule": match, Months } }];
    const rule = refOf(line);
    const on = { ...rule, shows: { ...rule.shows, [OFF]: "" } };
    return [
      ...(line.turnedOffOn === null ? [] : [{ do: "turn on", tab: TAGS_TAB, rule } as const]),
      ...(line.shows.Months === Months ? [] : [{ do: "edit", tab: TAGS_TAB, rule: on, fields: { Months } } as const]),
    ];
  });
  const gone = own.filter((l) => l.turnedOffOn === null && !tags.some((t) => sameName(l.cells.Tag.text, t.tag)));
  return [...wanted, ...gone.map((l) => ({ do: "turn off", tab: TAGS_TAB, rule: refOf(l) }) as const)];
}

/**
 * The changes that stop offers for this bank text: on its own row when it has one, else on a new row with only the flag.
 * None when it has the flag already. A row with only a flag that is turned off counts for nothing, so it is turned on, and
 * its Never send to Claude, which was off with it, stays off.
 */
export function changesNotToOffer(now: RulesNow, match: string): RuleChange[] {
  const own = linesOf(now, VENDORS_TAB).find((l) => match.trim() !== "" && sameName(l.cells[MATCH].text, match));
  if (own === undefined) return [{ do: "add", tab: VENDORS_TAB, fields: { [MATCH]: match, [FLAG]: "Yes" } }];
  const rule = refOf(own);
  const isOff = own.turnedOffOn !== null && own.shows.Vendor === "";
  const on = { ...rule, shows: { ...rule.shows, [OFF]: isOff ? "" : own.shows[OFF] } };
  const fields = {
    ...(own.shows[FLAG].toLowerCase() !== "yes" && { [FLAG]: "Yes" }),
    ...(isOff && own.shows[NEVER_SEND] !== "" && { [NEVER_SEND]: "" }),
  };
  return [
    ...(isOff ? [{ do: "turn on", tab: VENDORS_TAB, rule } as const] : []),
    ...(Object.keys(fields).length === 0 ? [] : [{ do: "edit", tab: VENDORS_TAB, rule: on, fields } as const]),
  ];
}

/** Whether a rule on the tabs is the one offered: the same bank text and vendor, and it gives the same. */
export function isRule(rule: VendorRule, offered: VendorRule): boolean {
  const tagsOf = ({ tags = [] }: VendorRule) => tags.map((t) => ({ ...t, months: monthsText(t.months ?? []) }));
  const [own, wanted] = [tagsOf(rule), tagsOf(offered)];
  return (
    sameName(rule.match, offered.match) &&
    sameName(rule.vendor, offered.vendor) &&
    (rule.category ?? "") === (offered.category ?? "") &&
    (rule.creditCategory ?? "") === (offered.creditCategory ?? "") &&
    own.length === wanted.length &&
    own.every((t) => wanted.some((w) => sameName(w.tag, t.tag) && w.months === t.months))
  );
}

function linesOf<T extends RuleTab>(now: RulesNow, tab: T): RuleLine<T>[] {
  return ruleLines(tab, now.tabs[GRID[tab]])?.lines ?? [];
}

/** A line found by its bank text or tag has an ID. */
const refOf = <T extends RuleTab>({ id, shows }: RuleLine<T>) => ({ id: id!, shows });
