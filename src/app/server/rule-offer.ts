// The rule offer: after the admin sets a bank line's Category or Tag, whether a vendor rule for it is worth adding or
// changing, and which bank lines that rule covers. Reads only.
//
// - Opening one reads the rule tabs and every open finance sheet's months, once. What was read is kept with the offer, so
//   the admin can shorten its bank text and see the count change with no read of Google.
// - It is asked for after the save, by a request of its own, so that no save waits for it. The admin may have set other
//   lines by the time it is there, and take it then, so the app keeps an offer for each line, in memory: it ends after ten
//   minutes, when its line gets a newer one, or with the app. Of more than ten the oldest goes.
// - A line goes by the bank's text when a kept export has its booking (line-bookings.ts), and else by its Vendor, which its
//   group then says.

import { randomUUID } from "node:crypto";
import { scrubBankIds } from "../../shared/bank-ids";
import { parseBankLineKey } from "../../shared/items/key";
import type { Program } from "../../shared/program";
import type { FieldRefusal, RuleChange, RulesNow } from "../../shared/rules/edit";
import { categoryErrors, ruleBook } from "../../shared/rules/load";
import {
  type MatchGroups,
  type MatchingLine,
  matchingLines,
  onlyLines,
  type Side,
  splitTags,
} from "../../shared/rules/match";
import { type OfferPlan, planOffer, type RuleOffer, type SetLine, type ValueSet } from "../../shared/rules/offer";
import { monthsText, type RuleBook } from "../../shared/rules/read";
import { changesToTake } from "../../shared/rules/take";
import type { OfferAsk, OfferedLines, OfferedRule, RuleOfferAnswer } from "../api";
import { finishedYearOf } from "./finished-years";
import { LineBookings } from "./line-bookings";
import { findLine, LINE_CHANGED } from "./lines";
import { dayOf } from "./month-tabs";
import { type BankLine, planInTurn, readGround, type RuleGround } from "./rule-plan";
import type { ReadWork, Refusal } from "./work-ports";

export const OFFER_KEPT_MS = 10 * 60_000;
/** Each keeps the months it was worked out from. */
export const OFFERS_KEPT = 10;
export const OFFER_ENDED = "The offer has ended. Read Again to see the bank lines as they are now.";
export const RULES_WRONG_NO_OFFER =
  "The vendor rules need fixing, so no rule is offered. Open Rules to see what's wrong.";
export const CHOOSE_SIDE =
  "This Category can be for payments out or payments in. Choose which of them the vendor rule is for.";

/** What an offer is worked out from. */
export interface OfferGround extends RuleGround {
  /** False when Drive didn't give every kept export, so that some lines may go by their Vendor for now. */
  isWhole: boolean;
}

/** An offer with all it was worked out from. */
interface OpenOffer {
  id: string;
  /** Its bank line's. */
  key: string;
  /** Counts what was asked for: of two on one line the one asked for last counts, whichever is there first. */
  asked: number;
  openedAt: Date;
  program: Program;
  line: SetLine;
  set: ValueSet;
  ground: OfferGround;
  book: RuleBook;
  /** Nothing said whether the line is a payment out or in when it opened. */
  hasSides: boolean;
}

type Columns = Record<"category" | "tag", boolean>;
type OfferWork = Pick<ReadWork, "ports" | "sheets" | "program" | "targets">;

export class RuleOffers {
  /** By ID, the oldest first. */
  private readonly open = new Map<string, OpenOffer>();
  private asked = 0;
  private readonly bookings = new LineBookings();

  /** What an offer is worked out from, as it is now: each line has its booking when a kept export does. */
  async read(work: OfferWork): Promise<OfferGround | { refuse: Refusal }> {
    const ground = await readGround(work, { withLines: true });
    return "refuse" in ground ? ground : { ...ground, ...(await this.bookings.on(ground.rows, work)) };
  }

  /** The offer for the line with this key, by what its Category and Tag hold now, for the columns the admin just set. */
  async openFor(work: OfferWork, key: string, columns: Columns): Promise<RuleOfferAnswer> {
    const { ports, program } = work;
    // A line of a finished year's opened month: an offer reads the unfinished years alone, so it wouldn't find it.
    const bankLine = parseBankLineKey(key);
    if (bankLine !== null && finishedYearOf(program, bankLine.tab) !== null) return noOffer();
    const asked = ++this.asked;
    const ground = await this.read(work);
    if ("refuse" in ground) return noOffer(ground.refuse.body.error);
    const { now, months, rows } = ground;
    const book = bookOf(now);
    if (book === null) return noOffer(RULES_WRONG_NO_OFFER);

    const cellsOf = async (title: string) => months.find((m) => m.title === title)!.cells;
    const found = await findLine({ listTabs: async () => months }, cellsOf, key, program);
    if (found === null) return noOffer(LINE_CHANGED);
    const { subject, tab, values, vendor } = found;
    const row = rows.find((r) => r.on.title === tab.title && r.rowIndex === values.row);
    const line: SetLine = {
      tab: tab.title,
      date: subject.date,
      amountCents: subject.cents,
      vendor,
      booking: row?.booking ?? null,
      moneyIn: row?.moneyIn ?? null,
    };
    const set: ValueSet = {
      ...(columns.category && { category: values.category.cell.text }),
      ...(columns.tag && { tags: splitTags(values.tag?.cell.text ?? "") }),
    };
    const plan = planOffer(line, set, book, now.categories.categories);
    if (plan.offers.length === 0) return { offer: null, ...whyIn(plan) };
    const offer: OpenOffer = {
      id: randomUUID(),
      key,
      asked,
      openedAt: ports.now(),
      program,
      line,
      set,
      ground,
      book,
      hasSides: plan.offers.some((o) => o.mustChooseSide),
    };
    this.keep(offer);
    return viewOf(offer, {});
  }

  private keep(offer: OpenOffer): void {
    this.endOld(offer.openedAt);
    const before = [...this.open.values()].find((o) => o.key === offer.key);
    if (before !== undefined && before.asked > offer.asked) return;
    if (before !== undefined) this.open.delete(before.id);
    this.open.set(offer.id, offer);
    const [oldest] = this.open.keys();
    if (this.open.size > OFFERS_KEPT) this.open.delete(oldest!);
  }

  /** The offer with other fields, by what was read when it opened; null when it has ended. */
  ask(id: string, asked: OfferAsk, now: Date): RuleOfferAnswer | null {
    const open = this.find(id, now);
    return open && viewOf(open, asked);
  }

  /** One of the offer's rules with those fields, for taking it: with the lines the admin saw. Null as in `ask`. */
  pick(id: string, asked: OfferAsk, at: number, now: Date): WorkedOut | null {
    const open = this.find(id, now);
    return (open && worked(open, asked).rules[at]) ?? null;
  }

  /** Ends the offer, once it is taken. */
  end(id: string): void {
    this.open.delete(id);
  }

  private find(id: string, now: Date): OpenOffer | null {
    this.endOld(now);
    return this.open.get(id) ?? null;
  }

  private endOld(now: Date): void {
    for (const { id, openedAt } of this.open.values())
      if (now.getTime() - openedAt.getTime() >= OFFER_KEPT_MS) this.open.delete(id);
  }
}

/** The rules as every reader takes them, or null while one, a Category or the setting has an error. */
export function bookOf(now: RulesNow): RuleBook | null {
  const book = ruleBook(now, now.settings);
  const isWrong = book.problems.some((p) => p.level === "error") || categoryErrors(now.categories).length > 0;
  return isWrong ? null : book;
}

/** The columns a request says were set, or null when it isn't one. */
export function columnsIn(body: unknown): Columns | null {
  const { set } = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (!Array.isArray(set) || set.length === 0 || !set.every((c) => c === "category" || c === "tag")) return null;
  return { category: set.includes("category"), tag: set.includes("tag") };
}

/** The fields a request asks an offer with, or null when it isn't one. */
export function askIn(body: unknown): OfferAsk | null {
  if (typeof body !== "object" || body === null) return null;
  const { bankText, vendor, side } = body as Record<string, unknown>;
  if (bankText !== undefined && typeof bankText !== "string") return null;
  if (vendor !== undefined && typeof vendor !== "string") return null;
  if (side !== undefined && side !== "out" && side !== "in") return null;
  return { bankText, vendor, side };
}

function noOffer(...says: string[]): RuleOfferAnswer {
  return { offer: null, why: { category: null, tag: null }, says };
}

function whyIn({ category, tag }: OfferPlan): Pick<RuleOfferAnswer, "why" | "says"> {
  const says = [category, tag].flatMap((v) => (v.offered || v.sentence === null ? [] : [v.sentence]));
  return {
    why: { category: category.offered ? null : category.why, tag: tag.offered ? null : tag.why },
    says: [...new Set(says)],
  };
}

/** One of an offer's rules with the admin's fields in it. */
export interface WorkedOut {
  offer: Pick<RuleOffer, "kind" | "rule" | "sets">;
  /** What taking it changes on the rule tabs, by what they showed when it opened. */
  changes: RuleChange[];
  refusals: FieldRefusal[];
  says: string[];
  /** By their place in `rows`. Both null when it is refused. */
  lines: OfferLines;
  rows: readonly BankLine[];
  isWhole: boolean;
  openedAt: Date;
}

/** What a rule covers, for each cell it sets; null for the other. */
export interface OfferLines {
  category: MatchGroups | null;
  tag: MatchGroups | null;
}

function worked(open: OpenOffer, asked: OfferAsk): { side: Side | null; plan: OfferPlan; rules: WorkedOut[] } {
  const { ground, book, set, hasSides } = open;
  const side = hasSides ? (asked.side ?? "out") : null;
  // A side the admin chose is as good as one the import record gives.
  const line = side === null ? open.line : { ...open.line, moneyIn: side === "in" };
  const plan = planOffer(line, set, book, ground.now.categories.categories);
  return { side, plan, rules: plan.offers.map((o) => workOut(open, o, asked)) };
}

function workOut({ ground, book, program, openedAt }: OpenOffer, offer: RuleOffer, asked: OfferAsk): WorkedOut {
  const { kind, sets } = offer;
  // The admin types a new rule's bank text and vendor; a rule that is there keeps its own.
  const typed = kind === "add" ? asked : {};
  const isTyped = typed.bankText !== undefined || typed.vendor !== undefined;
  const rule = {
    ...offer.rule,
    match: (typed.bankText ?? offer.rule.match).trim(),
    vendor: (typed.vendor ?? offer.rule.vendor).trim(),
  };
  const { now, rows } = ground;
  const own = { kind, rule, sets };
  const changes = changesToTake(now, own);
  const planned = planInTurn(now, changes, dayOf(openedAt));
  const refusals = "refusals" in planned ? planned.refusals : [];
  return {
    offer: own,
    changes,
    refusals,
    // They are about the fields as they were filled in, and the refusals say what is wrong with what was typed.
    says: isTyped ? [] : offer.sentences,
    lines: refusals.length > 0 ? { category: null, tag: null } : linesOf(rule, sets, book, rows, program),
    rows,
    isWhole: ground.isWhole,
    openedAt,
  };
}

function viewOf(open: OpenOffer, asked: OfferAsk): RuleOfferAnswer {
  const { side, plan, rules } = worked(open, asked);
  const { why, says } = whyIn(plan);
  const offer = { id: open.id, side, rules: rules.map(ruleView) };
  return { offer, why, says: [...(open.hasSides ? [CHOOSE_SIDE] : []), ...says] };
}

function ruleView({ offer: { kind, rule, sets }, refusals, says, lines }: WorkedOut): OfferedRule {
  return {
    kind,
    bankText: scrubBankIds(rule.match),
    vendor: scrubBankIds(rule.vendor),
    category: scrubBankIds(rule.category ?? ""),
    creditCategory: scrubBankIds(rule.creditCategory ?? ""),
    tags: (rule.tags ?? []).map((t) => ({ tag: scrubBankIds(t.tag), months: monthsText(t.months ?? []) })),
    sets,
    says,
    refusals,
    lines: { category: lines.category && shown(lines.category), tag: lines.tag && shown(lines.tag) },
  };
}

const SIDE_SET: Partial<Record<RuleOffer["sets"][number], Side>> = { category: "out", creditCategory: "in" };

export function linesOf(
  rule: RuleOffer["rule"],
  sets: RuleOffer["sets"],
  { table }: RuleBook,
  rows: readonly BankLine[],
  program: Program,
): OfferLines {
  const { vendorName, matchWindowDays } = program;
  const groups = matchingLines(rule, table, rows, [], vendorName, matchWindowDays, program);
  const side = sets.map((s) => SIDE_SET[s]).find((s) => s !== undefined);
  // A cell that looks empty and holds something, such as a formula, is never filled, so its line isn't counted for it.
  const isCounted = ({ at, holds }: MatchingLine, cell: "category" | "tag") => holds !== "" || rows[at]!.empty[cell];
  return {
    category:
      side === undefined ? null : onlyLines(groups.category, (l) => l.side === side && isCounted(l, "category")),
    tag: sets.includes("tags") ? onlyLines(groups.tag, (l) => isCounted(l, "tag")) : null,
  };
}

function shown({ head, filledNow, proposed, alreadyMatch }: MatchGroups): OfferedLines {
  const own = (lines: MatchGroups["filledNow"]) =>
    lines.map(({ vendor, date, amount, month, holds, gives, note }) => ({
      vendor,
      date,
      amount,
      month,
      holds,
      gives,
      note,
    }));
  return { head, filledNow: own(filledNow), proposed: own(proposed), alreadyMatch: own(alreadyMatch) };
}
