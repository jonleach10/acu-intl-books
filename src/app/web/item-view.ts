// A needs-attention item as a screen shows it, pure: a slip that opens in place, and what an opened item says, the same
// on a bank line as on a slip. What is wrong comes from the server in its own sentences. No DOM types here, so the tests
// run it on Node.

import type { CashPart, ClosedItemView, ItemView } from "../api";
import { proposalIn, saysOf } from "./proposal-view";

/** What an opened item says of itself. */
export interface ItemWords {
  /** What is wrong, a sentence each. */
  says: string[];
  facts: { term: string; texts: string[] }[];
}

/** An item on no bank line of the page. */
export interface SlipView {
  key: string;
  /** For what can be done with it; null when it can't be named. */
  id: string | null;
  name: string;
  /** What it's about: its kind's name; "" for one this version doesn't know. */
  about: string;
  says: string[];
  /** While it waits: "Needs you from 17.11.2026". */
  waits: string | null;
  /** Its label, while it is closed: opened, it says that itself. */
  tag: string | null;
  open: boolean;
  facts: ItemWords["facts"];
}

export const FACT_TERMS = {
  mayBeFor: "May Be For",
  mayBeCopy: "Receipt Filed On",
  cashLeft: "Cash Withdrawn",
  cashShort: "Cash Payments",
  cashNoReceipt: "Cash Payments With No Receipt",
  where: "Where It Is",
  label: "Label",
  also: "Also on This Bank Line",
  kind: "What It Was",
  dismissedOn: "Dismissed On",
  closedOn: "Closed On",
  by: "By",
  because: "Why",
  how: "How",
} as const;

/** What the page knows an item by from one read to the next. One with no ID goes by its place in the list. */
export function itemKey(item: ItemView, place: number): string {
  return item.id ?? `no-id-${place}`;
}

/** `lineName` words a bank line the item names when it is on the page, and gives null when it isn't. */
export function slipView(
  item: ItemView,
  { key, open, lineName }: { key: string; open: boolean; lineName: (key: string) => string | null },
): SlipView {
  const { what, kindName, says, waits, label, where, names } = item;
  return {
    key,
    id: item.id,
    name: what,
    about: kindName,
    says: saysOf(says, proposalIn(item)),
    waits,
    tag: open ? null : tagOf(label),
    open,
    facts: [
      ...fact(
        names?.as === "copy" ? FACT_TERMS.mayBeCopy : FACT_TERMS.mayBeFor,
        (names?.lines ?? []).map((n) => lineName(n.key) ?? n.what),
      ),
      ...whereFact(where),
      labelFact(label),
    ],
  };
}

/**
 * An item on a bank line, or a month's cash, opened: its row says the rest, `itemTabs` the line's other items, and
 * cash-view.ts what the cash is made of.
 */
export function rowItemWords({ says, label, also }: ItemView): ItemWords {
  return {
    says,
    facts: [
      labelFact(label),
      ...fact(
        FACT_TERMS.also,
        also.flatMap((other) => (other.id === null ? [other.kindName] : [])),
      ),
    ],
  };
}

/** One of a bank line's items, to choose from. */
export interface ItemTab {
  id: string;
  name: string;
  /** It is the one that shows. */
  on: boolean;
}

/**
 * The items of a bank line that has more than one, in the server's order, each by its kind. Two of a kind are numbered.
 * `chosen` shows, or the first while none is chosen or it is gone.
 */
export function itemTabs({ id, kindName, also }: ItemView, chosen: string | null): ItemTab[] {
  const all = [{ id, kindName }, ...also].flatMap((i) => (i.id === null ? [] : [{ id: i.id, kindName: i.kindName }]));
  if (all.length < 2) return [];
  const shown = all.find((i) => i.id === chosen) ?? all[0]!;
  return all.map((item) => {
    const alike = all.filter((i) => i.kindName === item.kindName);
    const name = alike.length === 1 ? item.kindName : `${item.kindName} ${alike.indexOf(item) + 1}`;
    return { id: item.id, name, on: item === shown };
  });
}

/** An open item with no row or slip of its own around it. */
export function openWords(item: ItemView): ItemWords {
  const { says, where, waits, cash } = item;
  return {
    says: [...says, ...(waits === null ? [] : [`${waits}.`])],
    facts: [...cashFacts(cash), ...whereFact(where), labelFact(item.label)],
  };
}

/** Which withdrawals and cash payments a month's cash is about, so that the admin can find them in the sheet. */
function cashFacts(cash: ItemView["cash"]): ItemWords["facts"] {
  if (cash === null) return [];
  const named = ({ vendor, date, amount }: CashPart) => [vendor, date, amount].filter(Boolean).join(", ");
  /** A Cash line's tab has a year only while more than one year is open. */
  const onTab = (part: CashPart) => (part.tab === "Cash" ? named(part) : `${named(part)}, on ${part.tab}`);
  return [
    ...fact(
      FACT_TERMS.cashLeft,
      cash.left.map((part) => `${named(part)}: ${part.open} unaccounted`),
    ),
    ...fact(
      FACT_TERMS.cashShort,
      cash.short.map((part) => `${onTab(part)}: ${part.open} more than was withdrawn`),
    ),
    ...fact(FACT_TERMS.cashNoReceipt, cash.withoutReceipt.map(onTab)),
  ];
}

/** An item that is over, in the list of closed ones: its row says when, by whom and how. */
export function closedRowWords({ kindName, where, label }: ClosedItemView): ItemWords {
  return {
    says: [],
    facts: [...fact(FACT_TERMS.kind, words(kindName)), ...whereFact(where), ...fact(FACT_TERMS.label, words(label))],
  };
}

/** An item that is over, with no row to say so. */
export function endedWords(item: ClosedItemView): ItemWords {
  const { state, kindName, closedAt, closedBy, how, because, where } = item;
  const dismissed = state === "dismissed";
  return {
    says: [],
    facts: [
      ...fact(FACT_TERMS.kind, words(kindName)),
      ...fact(dismissed ? FACT_TERMS.dismissedOn : FACT_TERMS.closedOn, words(closedAt)),
      ...fact(FACT_TERMS.by, words(closedBy)),
      ...fact(FACT_TERMS.because, words(because)),
      ...fact(FACT_TERMS.how, words(how)),
      ...whereFact(where),
    ],
  };
}

export function tagOf(label: string): string | null {
  return label === "" ? null : label;
}

function labelFact(label: string): ItemWords["facts"][number] {
  return { term: FACT_TERMS.label, texts: [label === "" ? "None" : label] };
}

function whereFact(where: string): ItemWords["facts"] {
  return fact(FACT_TERMS.where, words(where));
}

function words(text: string): string[] {
  return text === "" ? [] : [text];
}

function fact(term: string, texts: string[]): ItemWords["facts"] {
  return texts.length === 0 ? [] : [{ term, texts }];
}
