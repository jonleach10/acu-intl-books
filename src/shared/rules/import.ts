// The one-time import's rows: an alias table as the Vendors, Credits and Tags rows tool-setup
// --import-rules writes, in file order. Pure. readRules reads them back as the same table, vendors longest
// first (the round-trip test pins it).
//
// Rule text with a bank identifier is never written: a match is cut before its first identifier
// and the rule imported turned off today, for support to check and turn on. A rule whose cut leaves nothing, or
// repeats another rule, is left out, as is one with an identifier outside its match and an allowed tag that holds
// one. A credit rule that repeats an earlier one is left out too: the file's first match means it never decides a
// credit. Each is listed, by row or by its place in the file, never by its text.

import { type CalendarDate, formatDate } from "../dates";
import { type AliasTable, normaliseName, type VendorAlias } from "../../tools/import-bank-statement/aliases";
import { monthsText } from "./read";
import { CREDITS_HEADERS, CREDITS_TAB, TAGS_HEADERS, TAGS_TAB, VENDORS_HEADERS, VENDORS_TAB } from "./tabs";
import { cutBeforeBankId, mayHoldBankId } from "./text-check";

export type LeftOutWhy =
  | "nothing left after the cut"
  | "repeats a rule after the cut"
  | "repeats a rule"
  | "a bank identifier outside its match"
  | "a bank identifier in its tag";

export interface ImportedRules {
  /** The rows under each tab's header, each in its header order, in file order. */
  vendors: string[][];
  credits: string[][];
  tags: string[][];
  /** The alias file's creditDefault, for a blank Other credits category; "" when it may hold a bank identifier. */
  otherCreditsCategory: string;
  /** Vendor rules, both on, whose outcome changes under longest first: a shorter match above a longer one it starts. */
  orderMatters: { shorterRow: number; longerRow: number }[];
  /**
   * Rules cut before a bank identifier and imported turned off, by their row on the tab. `takenBy`: the row of the vendor
   * rule that decides its lines until it is on, when a shorter one does.
   */
  cut: { tab: typeof VENDORS_TAB | typeof CREDITS_TAB; row: number; takenBy?: number }[];
  /** Rules not imported, by their place in the file's list (0-based). `takenBy`: as for a cut one. */
  leftOut: {
    tab: typeof VENDORS_TAB | typeof CREDITS_TAB | typeof TAGS_TAB;
    entry: number;
    why: LeftOutWhy;
    takenBy?: number;
  }[];
}

/** A rule's match as the import decides it: whole, cut before an identifier, or nothing left. */
type Match = { text: string; cut: boolean } | null;

export function rulesFromAliasTable(table: AliasTable, today: CalendarDate): ImportedRules {
  const leftOut: ImportedRules["leftOut"] = [];
  const cut: ImportedRules["cut"] = [];
  const off = formatDate(today);

  // Vendors: the keys of rules imported whole come first, so a cut rule never takes one.
  const vendorMatches = table.vendors.map((v) => cutMatch(v.match));
  const vendorKeys = new Set(vendorMatches.flatMap((m) => (m && !m.cut ? [normaliseName(m.text)] : [])));
  const vendors: { alias: VendorAlias; match: string; cut: boolean }[] = [];
  table.vendors.forEach((alias, entry) => {
    const match = vendorMatches[entry]!;
    const others = [alias.vendor, alias.category, alias.creditCategory, ...(alias.tags ?? []).map((t) => t.tag)];
    if (others.some((t) => t != null && mayHoldBankId(t)))
      return void leftOut.push({ tab: VENDORS_TAB, entry, why: "a bank identifier outside its match" });
    if (match === null) return void leftOut.push({ tab: VENDORS_TAB, entry, why: "nothing left after the cut" });
    if (match.cut) {
      if (vendorKeys.has(normaliseName(match.text)))
        return void leftOut.push({ tab: VENDORS_TAB, entry, why: "repeats a rule after the cut" });
      vendorKeys.add(normaliseName(match.text));
      cut.push({ tab: VENDORS_TAB, row: vendors.length + 2 });
    }
    vendors.push({ alias, match: match.text, cut: match.cut });
  });
  // A rule that isn't on no longer decides its lines, so a shorter one may: told, never left to be noticed.
  const takenBy = (alias: VendorAlias): { takenBy?: number } => {
    const own = normaliseName(alias.match);
    const shorter = vendors
      .map((v, i) => ({ key: normaliseName(v.match), on: !v.cut, row: i + 2 }))
      .filter((v) => v.on && own.startsWith(v.key))
      .sort((a, b) => b.key.length - a.key.length)[0];
    return shorter === undefined ? {} : { takenBy: shorter.row };
  };
  for (const c of cut) Object.assign(c, takenBy(vendors[c.row - 2]!.alias));
  for (const l of leftOut) Object.assign(l, takenBy(table.vendors[l.entry]!));

  // Credits, likewise; a rule's key is its kind of match with its text.
  const creditKey = (kind: string, text: string): string => `${kind}: ${normaliseName(text)}`;
  const creditMatches = table.credits.map((c) => cutMatch(c.counterparty ?? c.text!));
  const creditKeys = new Set(
    table.credits.flatMap((c, i) => {
      const m = creditMatches[i]!;
      return m && !m.cut ? [creditKey(c.counterparty !== undefined ? "counterparty" : "text", m.text)] : [];
    }),
  );
  const credits: string[][] = [];
  const wholeWritten = new Set<string>();
  table.credits.forEach((rule, entry) => {
    const match = creditMatches[entry]!;
    const kind = rule.counterparty !== undefined ? "counterparty" : "text";
    // An alias file's rule always has its Category.
    const category = rule.category ?? "";
    if (mayHoldBankId(category))
      return void leftOut.push({ tab: CREDITS_TAB, entry, why: "a bank identifier outside its match" });
    if (match === null) return void leftOut.push({ tab: CREDITS_TAB, entry, why: "nothing left after the cut" });
    if (!match.cut) {
      // The file's first match wins, so a later rule with the same key never decides a credit.
      if (wholeWritten.has(creditKey(kind, match.text)))
        return void leftOut.push({ tab: CREDITS_TAB, entry, why: "repeats a rule" });
      wholeWritten.add(creditKey(kind, match.text));
    } else {
      if (creditKeys.has(creditKey(kind, match.text)))
        return void leftOut.push({ tab: CREDITS_TAB, entry, why: "repeats a rule after the cut" });
      creditKeys.add(creditKey(kind, match.text));
      cut.push({ tab: CREDITS_TAB, row: credits.length + 2 });
    }
    const cells: Record<(typeof CREDITS_HEADERS)[number], string> = {
      "Counterparty starts with": kind === "counterparty" ? match.text : "",
      "Text contains": kind === "text" ? match.text : "",
      Category: category,
      "Turned off on": match.cut ? off : "",
    };
    credits.push(CREDITS_HEADERS.map((h) => cells[h]));
  });

  // Tags: each vendor's tag rules, then every allowed tag no imported vendor uses, with a blank Vendor rule. A
  // tag a vendor lists twice is one row (its key is the tag with the vendor rule) with both rules' months, so each
  // month keeps its tag; a rule for every month makes the row every month.
  const vendorTagRows = new Map<string, { tag: string; match: string; months: Set<number> | null }>();
  const used = new Set<string>();
  for (const { alias, match } of vendors)
    for (const rule of alias.tags ?? []) {
      used.add(normaliseName(rule.tag));
      const key = `${normaliseName(rule.tag)}|${normaliseName(match)}`;
      const earlier = vendorTagRows.get(key);
      const months = rule.months === undefined ? null : new Set(rule.months);
      if (earlier === undefined) vendorTagRows.set(key, { tag: rule.tag, match, months });
      else if (earlier.months !== null) earlier.months = months && new Set([...earlier.months, ...months]);
    }
  const tags: string[][] = [...vendorTagRows.values()].map(({ tag, match, months }) => {
    return row(TAGS_HEADERS, { Tag: tag, "Vendor rule": match, Months: monthsText(months ?? []) });
  });
  (table.tags ?? []).forEach((tag, entry) => {
    if (mayHoldBankId(tag)) return void leftOut.push({ tab: TAGS_TAB, entry, why: "a bank identifier in its tag" });
    if (used.has(normaliseName(tag))) return;
    used.add(normaliseName(tag));
    tags.push(row(TAGS_HEADERS, { Tag: tag }));
  });

  return {
    vendors: vendors.map(({ alias, match, cut: isCut }) =>
      row(VENDORS_HEADERS, {
        "Bank text starts with": match,
        Vendor: alias.vendor,
        Category: alias.category ?? "",
        "Credit category": alias.creditCategory ?? "",
        "Turned off on": isCut ? off : "",
      }),
    ),
    credits,
    tags,
    otherCreditsCategory: mayHoldBankId(table.creditDefault ?? "") ? "" : (table.creditDefault ?? ""),
    orderMatters: orderMatters(vendors.map((v) => (v.cut ? null : v.match))),
    cut,
    leftOut: leftOut.sort((a, b) => tabRank(a.tab) - tabRank(b.tab) || a.entry - b.entry),
  };
}

const tabRank = (tab: string): number => [VENDORS_TAB, CREDITS_TAB, TAGS_TAB].indexOf(tab);

function row<H extends string>(headers: readonly H[], cells: Partial<Record<H, string>>): string[] {
  return headers.map((h) => cells[h] ?? "");
}

/** The match whole, or cut before its first bank identifier and trimmed; null when nothing is left. */
function cutMatch(text: string): Match {
  const match = cutBeforeBankId(text);
  return match.cut && match.text === "" ? null : match;
}

/** For each match that starts a longer one listed below it: the two rows on the Vendors tab. Null: a rule that is off. */
function orderMatters(matches: readonly (string | null)[]): ImportedRules["orderMatters"] {
  const found: ImportedRules["orderMatters"] = [];
  const keys = matches.map((m) => (m === null ? null : normaliseName(m)));
  keys.forEach((shorter, i) =>
    keys.forEach((longer, j) => {
      if (shorter === null || longer === null) return;
      if (j > i && longer.length > shorter.length && longer.startsWith(shorter))
        found.push({ shorterRow: i + 2, longerRow: j + 2 });
    }),
  );
  return found;
}
