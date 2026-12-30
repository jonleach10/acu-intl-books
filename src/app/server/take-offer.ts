// Taking a rule offer, or saying not to offer again: each one single action (single-action.ts). One click may write a rule,
// fill many cells of the finance sheets and add items to the Needs attention tab, so it is a one-way door. Only its
// routes and the undo of a change reach it, and a test fails if anything else does.
//
// - The sheets are read again first. A rule or a line that changed since the offer opened is a refusal, with nothing
//   written, but for a line that was filled since: it is left alone whole, and proposed like any other that holds
//   something else.
// - The rule is the first Change and the lines come next, both as a change to a rule writes them (change-rule.ts). Then each
//   line that holds something else gets a proposal, in the rule's own Change: undo leaves an added line as it is, and it
//   can't hold up the undo of the rule.
// - A proposal the admin dismissed with the same values isn't raised again: the store sees to it.
// - The lines or the proposals can fail with the rule in. The offer then stays, and the same request finishes: it finds the
//   rule there, and the log names the Change that wrote it. The lines it then fills are an action of their own, and the
//   rule's undo takes them back too (rule-fills.ts), as for a changed rule. Once all of it is in, the offer has ended.
// - Undoing the rule leaves its proposals to `closeUndoneProposals`, which the undo's own click calls.

import { bankLineSubjects } from "../../shared/items/bank-lines";
import { bankLineKey, formatKey, type RowSubject } from "../../shared/items/key";
import { KINDS } from "../../shared/items/kinds";
import { addedNow, type FoundItem, ITEMS_TAB, isTypedIn, newestByKey, newLine, stateOf } from "../../shared/items/line";
import type { RuleProposal } from "../../shared/items/rule-proposal";
import { ItemLineRefused, ItemReader, ItemStore, NoItemsTab } from "../../shared/items/store";
import { moneyOf } from "../../shared/program-format";
import type { FieldRefusal } from "../../shared/rules/edit";
import { RULE_BOOK_TABS } from "../../shared/rules/load";
import { sameName, splitTags, type VendorRule } from "../../shared/rules/match";
import { planProposals, type Proposals, proposalsToClose, RECHECK_PROPOSAL } from "../../shared/rules/proposal";
import { changesNotToOffer, isRule } from "../../shared/rules/take";
import { localIso, newRunId } from "../../shared/run-lock/record";
import { adminOverwrite } from "../../shared/write-path/admin-overwrite";
import { WriteRefused } from "../../shared/write-path/run";
import type { OfferRefused, OfferTaken } from "../api";
import { fillLines, type Outcome, saysOf, standingChange, writeRule } from "./change-rule";
import { plural } from "./month-words";
import { dayOf } from "./month-tabs";
import type { Click } from "./problems";
import {
  askIn,
  bookOf,
  linesOf,
  OFFER_ENDED,
  type OfferLines,
  type RuleOffers,
  RULES_WRONG_NO_OFFER,
  type WorkedOut,
} from "./rule-offer";
import { type BankLine, type LineFill, planInTurn, readGround, type RuleGround, type RulesWrite } from "./rule-plan";
import { type ActionApp, type ActionResult, type SeenAt, singleAction } from "./single-action";
import { readGroups } from "./undo";
import type { ReadWork, Refusal, WriteWork } from "./work-ports";

const TAKING: Click = "Taking a rule offer";
export const NOT_A_TAKE = "That isn't something the app can do with an offer.";
export const RULES_SINCE =
  "The rules changed since this was offered, so nothing was changed. Read Again to see it as it is now.";
export const LINES_SINCE = "This would fill other bank lines than you saw. Read Again to see what it fills now.";
export const EXPORTS_SINCE =
  "The app can't match the bank lines as it did for this offer, so nothing was changed. Try again, or Read Again to see them as they are now.";
const NOT_PROPOSED =
  "The proposals couldn't be added to the Needs attention tab, though the rule is saved. Try again to finish.";

export type TakeAnswer =
  { status: 200; body: OfferTaken } | { status: Refusal["status"] | 400 | 502; body: OfferRefused };

/** What taking an offer writes. */
interface Plan {
  picked: WorkedOut;
  ground: RuleGround;
  /** No cells when an earlier click wrote the rule. */
  write: RulesWrite;
  /** The Change of that click; "" for none. */
  earlier: string;
  /** The rule as the tabs then have it. */
  rule: VendorRule;
  lines: OfferLines;
  fills: LineFill[];
  /** The previewed cells, by name, that are empty still or hold the rule's value already. */
  still: ReadonlySet<string>;
}

/** What became of an offer that is taken. */
interface Taken {
  plan: Plan;
  outcome: Omit<Outcome, "planned">;
  /** The lines that then have an open proposal, by their keys. */
  proposed: ReadonlySet<string>;
  /** Why a line can't have one, each a sentence. */
  notMade: ReadonlySet<string>;
  /** The proposals aren't all in. */
  missed: boolean;
}

/** Takes one of the offer's rules, as a request's body asks, and gives the whole answer. It never throws. */
export async function takeOffer(app: ActionApp, offers: RuleOffers, id: string, body: unknown): Promise<TakeAnswer> {
  const asked = askIn(body);
  const at = (body as { rule?: unknown } | null)?.rule ?? 0;
  if (asked === null || typeof at !== "number") return { status: 400, body: { error: NOT_A_TAKE } };
  /** Set once the rule is in: what comes after it is no failed save. */
  let saved = null as Taken | null;
  /** The problem kept of the first thing that failed after it. */
  let problemId = undefined as string | undefined;

  const result = await singleAction<Plan, void>(app, {
    why: "The admin took a rule offer",
    click: TAKING,
    opens: RULE_BOOK_TABS,
    check: async (work) => {
      const picked = offers.pick(id, asked, at, work.ports.now());
      if (picked === null) return refused(410, OFFER_ENDED);
      if (picked.refusals.length > 0) return unsaved(picked);
      const plan = await planTake(work, offers, picked);
      return "refuse" in plan ? plan : { go: plan, seen: seenIn(plan.write) };
    },
    write: async (work, plan) => {
      const { picked, write, earlier, fills, rule } = plan;
      const why = whyOf(picked);
      const change = write.cells.length > 0 ? await writeRule(work, write.cells, why) : earlier;
      const outcome = { refused: new Set<string>(), failed: new Set<string>(), unsure: new Set<string>(), change };
      saved = { plan, outcome, proposed: new Set(), notMade: new Set(), missed: true };
      const failing = (what: string) => (err: unknown) => {
        // An item that changed meanwhile is a refusal: nothing failed, and it keeps no problem.
        const isRefused = err instanceof ItemLineRefused || err instanceof WriteRefused;
        const at = { logged: work.ports.rowsLogged(), program: work.program };
        const id = isRefused ? undefined : app.problems.clickFailed(err, TAKING, at).id;
        problemId ??= id;
        app.opts.log(`${what}: ${id === undefined ? app.problems.errorLine(err) : app.problems.forLog(id, err)}`);
        app.dropPorts(work.program);
      };
      await fillLines(work, { fills, bankText: rule.match }, outcome).catch(
        failing("Filling an offered rule's bank lines"),
      );
      try {
        // A line that got something else in the moment before the write is proposed too: it is only seen by looking again.
        const lines = outcome.refused.size === 0 ? plan : await linesAgain(work, offers, plan);
        const { items, notMade } = proposalsOf(work, rule, lines, change);
        saved = {
          ...saved,
          proposed: await propose(work, items, rule.match, change),
          notMade: new Set(notMade.map((n) => n.sentence)),
          missed: false,
        };
      } catch (err) {
        failing("Adding an offered rule's proposals")(err);
      }
    },
  });

  // First: a line that changed in the moment since makes the action's own answer a 409, though the rule is in.
  if (saved === null && result.status !== 200) return refusalOf(result);
  const taken = takenOf(saved!, problemId);
  if (taken.notFilled + taken.notSure === 0 && taken.missed === undefined) offers.end(id);
  return { status: 200, body: taken };
}

/**
 * Stops offers for the bank text of one of the offer's rules, by the flag on its own row or on a new row with only that,
 * and ends the offer. No bank line is touched. It never throws.
 */
export async function stopOffers(
  app: ActionApp,
  offers: RuleOffers,
  id: string,
  body: unknown,
): Promise<{ status: 200; body: { saved: true; change?: string } } | Exclude<TakeAnswer, { status: 200 }>> {
  const asked = askIn(body);
  const at = (body as { rule?: unknown } | null)?.rule ?? 0;
  if (asked === null || typeof at !== "number") return { status: 400, body: { error: NOT_A_TAKE } };
  const result = await singleAction<{ write: RulesWrite; match: string }, string>(app, {
    why: "The admin stopped rule offers for a vendor",
    click: "Stopping rule offers",
    opens: RULE_BOOK_TABS,
    check: async (work) => {
      const picked = offers.pick(id, asked, at, work.ports.now());
      if (picked === null) return refused(410, OFFER_ENDED);
      const { match } = picked.offer.rule;
      const ground = await readGround(work, { withLines: false });
      if ("refuse" in ground) return ground;
      const write = planInTurn(ground.now, changesNotToOffer(ground.now, match), dayOf(work.ports.now()));
      if ("refusals" in write) return unsaved(write);
      return { go: { write, match }, seen: seenIn(write) };
    },
    write: async (work, { write, match }) =>
      write.cells.length === 0 ? "" : writeRule(work, write.cells, `The admin stopped rule offers for: ${match}`),
  });
  if (result.status !== 200) return refusalOf(result);
  offers.end(id);
  return { status: 200, body: { saved: true, ...(result.value === "" ? {} : { change: result.value }) } };
}

/**
 * Closes the open proposals of every rule change that is undone, as one Change, and says how many. For the click that undid
 * one, once its undo is done and noted in the log: undo itself never touches an item's line that was added. The undo is
 * done whatever happens here, so it never throws: support's log says what failed, and the next undo of a rule closes the rest,
 * since this goes by the log and not by what one undo did.
 */
export async function closeUndoneProposals(app: ActionApp, work: WriteWork & { person: string }): Promise<number> {
  try {
    return await closeUndone(work);
  } catch (err) {
    app.opts.log(`Closing an undone rule's proposals: ${app.problems.errorLine(err)}`);
    app.dropPorts(work.program);
    return 0;
  }
}

async function closeUndone({ ports, program, targets, person }: WriteWork & { person: string }): Promise<number> {
  const tool = await ports.openSheets(targets.tool);
  const grid = await tool.readCells(ITEMS_TAB);
  // One read, however many lines are looked at.
  const reader = new ItemReader({ listTabs: () => tool.listTabs(), readCells: async () => grid }, KINDS);
  const lines = await reader.read();
  if (!lines.some((l) => l.known && l.key.kind === RECHECK_PROPOSAL && stateOf(l) === "open")) return 0;
  const { changes } = await readGroups(ports, program, targets);
  const over = proposalsToClose(lines, {
    lineOf: () => undefined,
    isUndone: (change) => changes.get(change)?.undoneWhole ?? false,
  }).filter(({ line }) => !isTypedIn(line));
  if (over.length === 0) return 0;
  const now = ports.now();
  const at = localIso(now, -now.getTimezoneOffset());
  const closing = { do: "close", how: over[0]!.how, at, by: { person }, change: "?" } as const;
  // Closing writes a line's Key and Added again as they are, and those are filled.
  const seen = (await Promise.all(over.map(({ line }) => reader.cellsOf(line, closing)))).flat();
  const store = await ItemStore.open(ports, targets.tool, KINDS);
  await ports.under(
    "proposals",
    "The vendor rule was undone, and its proposals with it",
    (changeId) =>
      store.close(
        over.map((o) => o.line),
        [],
        closing,
        changeId,
      ),
    adminOverwrite(seen),
  );
  return over.length;
}

/** Plans it on the sheets as they are now. */
async function planTake(work: ReadWork, offers: RuleOffers, picked: WorkedOut): Promise<Plan | { refuse: Refusal }> {
  const { ports, program, targets } = work;
  const { offer, changes, openedAt } = picked;
  const ground = await offers.read(work);
  if ("refuse" in ground) return ground;
  const { now, rows } = ground;
  // Some lines would go by their Vendor now and by the bank's text in the preview, or the other way round.
  if (ground.isWhole !== picked.isWhole) return refused(409, EXPORTS_SINCE);
  const book = bookOf(now);
  if (book === null) return refused(422, RULES_WRONG_NO_OFFER);

  const ownIn = (vendors: readonly VendorRule[]) => vendors.find((v) => sameName(v.match, offer.rule.match));
  const there = ownIn(book.table.vendors);
  let write: RulesWrite = { cells: [], alsoSeen: [], then: now };
  let earlier = "";
  if (there !== undefined && isRule(there, offer.rule)) {
    // Only a click since the offer opened can have taken it. Otherwise somebody typed the same rule on the tab.
    const opened = newRunId(openedAt, -openedAt.getTimezoneOffset(), "000000");
    earlier = standingChange(await readGroups(ports, program, targets), whyOf(picked), opened);
    if (earlier === "") return refused(409, RULES_SINCE);
  } else {
    const planned = planInTurn(now, changes, dayOf(ports.now()));
    if ("refusals" in planned) return refused(409, RULES_SINCE);
    write = planned;
  }
  const after = bookOf(write.then);
  const rule = after && ownIn(after.table.vendors);
  if (!rule || !isRule(rule, offer.rule)) return refused(409, RULES_SINCE);

  const lines = linesOf(rule, offer.sets, after, rows, program);
  const seen = seenAsFilled(picked);
  const all = cellsOf(lines, rows, "filledNow");
  const names = new Set([...seen.values()].flat());
  if (!all.flatMap(namesOf).every((name) => names.has(name))) return refused(409, LINES_SINCE);
  // As with a changed rule, a line one of whose cells got something else since is left alone whole.
  const still = new Set([...all, ...cellsOf(lines, rows, "alreadyMatch")].flatMap(namesOf));
  // An empty cell that nobody touched and the rule no longer fills: the lines are matched another way than the admin saw.
  const byId = new Map(rows.map((r) => [r.id, r]));
  const isUncovered = cellsOf(picked.lines, picked.rows, "filledNow").some(({ line, cells }) =>
    cells.some((c) => {
      const isEmpty = byId.get(line.id)?.empty[c.column === "Category" ? "category" : "tag"];
      return isEmpty && !still.has(nameOf(line, c));
    }),
  );
  if (isUncovered) return refused(409, LINES_SINCE);
  const fills = all.filter(({ line }) => seen.get(line.id)!.every((name) => still.has(name)));
  if ([lines.category, lines.tag].some((g) => g !== null && g.proposed.length > 0)) {
    try {
      await new ItemReader(await ports.openSheets(targets.tool), KINDS).read();
    } catch (err) {
      if (err instanceof NoItemsTab) return refused(422, err.message);
      throw err;
    }
  }
  return { picked, ground, write, earlier, rule, lines, fills, still };
}

/** The cells the admin saw as filled now, by the letters that name their line. */
const seenAsFilled = ({ lines, rows }: WorkedOut): Map<string, string[]> =>
  new Map(cellsOf(lines, rows, "filledNow").map((f) => [f.line.id, namesOf(f)]));

/** One group's cells, each with what the rule gives it, a line at a time in the sheet's order. */
function cellsOf(
  { category, tag }: OfferLines,
  rows: readonly BankLine[],
  group: "filledNow" | "alreadyMatch",
): LineFill[] {
  const cells = [
    ...(category?.[group] ?? []).map(({ at, gives }) => {
      const line = rows[at]!;
      return { line, cell: { column: "Category" as const, col: line.categoryCol, text: gives } };
    }),
    ...(tag?.[group] ?? []).map(({ at, gives }) => {
      const line = rows[at]!;
      return { line, cell: { column: "Tag" as const, col: line.tagCol!, text: gives } };
    }),
  ];
  return [...Map.groupBy(cells, (c) => c.line)].map(([line, own]) => ({ line, cells: own.map((c) => c.cell) }));
}

const namesOf = ({ line, cells }: LineFill): string[] => cells.map((c) => nameOf(line, c));

/**
 * One cell with what the rule gives it. The tags' order and spelling don't count: the preview has them as the admin's own
 * cell does, and the rule on the tab in the tab's order.
 */
function nameOf({ id }: BankLine, { column, text }: LineFill["cells"][number]): string {
  const value = column === "Tag" ? splitTags(text.toLowerCase()).sort().join(", ") : text;
  return [id, column, value].join("|");
}

/** What the taken rule covers by now. */
async function linesAgain(
  work: WriteWork,
  offers: RuleOffers,
  { picked, rule }: Plan,
): Promise<Pick<Plan, "ground" | "lines">> {
  const ground = await offers.read(work);
  const book = "refuse" in ground ? null : bookOf(ground.now);
  if ("refuse" in ground || book === null || ground.isWhole !== picked.isWhole)
    throw new Error("The rules, the months or the bank's exports can't be read as they were");
  return { ground, lines: linesOf(rule, picked.offer.sets, book, ground.rows, work.program) };
}

/**
 * Adds the proposals in the rule's own Change, and gives the keys of the lines that then have an open one. One the admin
 * dismissed with the same values is left out.
 */
async function propose(
  work: WriteWork & { person: string },
  items: readonly FoundItem[],
  bankText: string,
  change: string,
): Promise<Set<string>> {
  if (items.length === 0) return new Set();
  const { ports, targets } = work;
  const store = await ItemStore.open(ports, targets.tool, KINDS);
  const newest = newestByKey(await store.read(), KINDS);
  const lastOf = ({ key }: FoundItem) => newest.get(formatKey(key, KINDS));
  const open = items.filter((item) => {
    const last = lastOf(item);
    return last === undefined || stateOf(last) !== "dismissed";
  });
  // One that an undone rule left open would keep the new one out, and close with the next undo.
  const isOfAnother = (item: FoundItem): boolean => {
    const last = lastOf(item);
    if (last === undefined || stateOf(last) !== "open" || last.holds.state !== "read") return false;
    return (last.holds.data as RuleProposal).change !== change;
  };
  if (open.some(isOfAnother)) await closeUndone(work);
  const now = ports.now();
  const added = addedNow(now, -now.getTimezoneOffset());
  // On its own when an earlier click wrote the rule, and its Why then says so.
  await ports.under("rule", `Proposed by the vendor rule: ${bankText}`, () =>
    store.add(open.map((item) => newLine(item, added))),
  );
  return new Set(open.map((i) => bankLineKey(i.key.subject as RowSubject)));
}

/** A proposal for each line that holds something else than the rule gives. */
function proposalsOf(
  { program }: WriteWork,
  rule: VendorRule,
  { ground, lines }: Pick<Plan, "ground" | "lines">,
  change: string,
): Proposals {
  const { months, rows } = ground;
  const money = moneyOf(program);
  const subjects = new Map(
    months.map(({ title, cells }) => [
      title,
      new Map(bankLineSubjects(title, cells, money).map((s) => [s.row, s.subject])),
    ]),
  );
  const subjectOf = (at: number): RowSubject | null => {
    const { tab, rowIndex } = rows[at]!;
    return subjects.get(tab)!.get(rowIndex + 1) ?? null;
  };
  const made = (["Category", "Tag"] as const).map((column) => {
    const own = column === "Category" ? lines.category : lines.tag;
    return planProposals({ column, rule, lines: own?.proposed ?? [], rows, subjectOf, change });
  });
  return { items: made.flatMap((p) => p.items), notMade: made.flatMap((p) => p.notMade) };
}

/** Counts the lines the admin saw as filled by what became of each, and those that are proposed. */
function takenOf({ plan, outcome, proposed, notMade, missed }: Taken, problemId: string | undefined): OfferTaken {
  const counts = { filled: 0, leftAlone: 0, notFilled: 0, notSure: 0 };
  for (const [id, names] of seenAsFilled(plan.picked)) {
    if (outcome.unsure.has(id)) counts.notSure++;
    else if (outcome.failed.has(id)) counts.notFilled++;
    else if (!outcome.refused.has(id) && names.every((name) => plan.still.has(name))) counts.filled++;
    else counts.leftAlone++;
  }
  const n = proposed.size;
  const holds = `${plural(n, "bank line")} ${n === 1 ? "holds" : "hold"} something else`;
  const says = [
    ...[saysOf(counts, 0, null)].filter((s) => s !== null),
    ...(n > 0 ? [`${holds}, so the rule's value is proposed for you to check.`] : []),
    ...notMade,
  ];
  return {
    saved: true,
    ...counts,
    proposed: n,
    says: says.length === 0 ? null : says.join(" "),
    change: outcome.change,
    ...(missed ? { missed: NOT_PROPOSED } : {}),
    ...(problemId === undefined ? {} : { problemId }),
  };
}

/** As a rule added or changed on the Rules page has it. */
function whyOf({ offer }: WorkedOut): string {
  return `The admin ${offer.kind === "add" ? "added" : "changed"} the vendor rule: ${offer.rule.match}`;
}

const seenIn = ({ cells, alsoSeen }: RulesWrite): SeenAt[] =>
  [...cells, ...alsoSeen].map((c) => ({ ...c, where: "Tool spreadsheet" }));

function refused(status: Refusal["status"], error: string): { refuse: Refusal } {
  return { refuse: { status, body: { error } } };
}

function unsaved({ refusals }: { refusals: FieldRefusal[] }): { refuse: Refusal } {
  return { refuse: { status: 422, body: { error: refusals.map((r) => r.sentence).join(" "), refusals } } };
}

/** The cells that changed hold the sheet's own text, so they never go out. */
function refusalOf(result: Exclude<ActionResult<unknown>, { status: 200 }>): Exclude<TakeAnswer, { status: 200 }> {
  if (result.status === 502) {
    const { error, problemId } = result.body;
    return { status: 502, body: { error, problemId } };
  }
  if ("changed" in result.body) return { status: 409, body: { error: RULES_SINCE } };
  return { status: result.status, body: result.body };
}
