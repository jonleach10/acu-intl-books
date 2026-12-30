// Adding, editing, turning off and turning on a rule, and filling the bank lines a vendor rule covers: one single action
// (single-action.ts). One click may write a rule and many cells of the finance sheets, so it is a one-way door: a test
// fails if anything reaches it that isn't meant to.
//
// - The rule is the first Change, in one batch, which the write path takes whole or refuses whole. The rest of the rule's
//   row is logged with it, so undoing the action finds the rule, and keeps all of it when the rule changed since.
// - Then each bank line is a Change of its own, in one write for each month tab: Google takes 60 reads a minute, and a
//   write costs two however many lines it has. A line that moved, or one of whose cells was filled, since the preview is
//   left alone whole, and only it.
// - Each cell to fill is named as one that holds nothing, so the write path refuses it when it holds anything by then.
// - The rule and the lines are two spreadsheets, so the lines can fail with the rule in. The rule then stands, with the
//   lines filled so far, and the answer says how many are, how many aren't, and how many it can't say because Google
//   gave no clear answer. The same request again finds the rule as asked, writes only the lines left, and logs them as an
//   action of its own. Its answer still names the Change that wrote the rule, which the log tells: that is the one to undo,
//   and its undo takes back what the later clicks filled too (rule-fills.ts).

import { scrubBankIds } from "../../shared/bank-ids";
import { isRateLimited, refusedByGoogle } from "../../shared/google-errors";
import type { LogGroups } from "../../shared/log/read";
import type { RuleChange } from "../../shared/rules/edit";
import { RULE_BOOK_TABS } from "../../shared/rules/load";
import { buildUpdateCellsRequest } from "../../shared/sheet-cells";
import { type AdminOverwrite, adminOverwrite, type SeenCell } from "../../shared/write-path/admin-overwrite";
import type { RuleRefused, RuleSaved } from "../api";
import { plural } from "./month-words";
import {
  asConfirmed,
  changeIn,
  confirmedIn,
  isStillEmpty,
  type LineFill,
  lineOfName,
  namesOf,
  planChange,
  type PlannedRule,
  previewOf,
  ruleNow,
} from "./rule-plan";
import { type ActionApp, singleAction } from "./single-action";
import { readGroups } from "./undo";
import type { Refusal, WriteWork } from "./work-ports";

export const NOT_A_RULE_CHANGE = "That isn't something the app can do to a rule.";
export const OTHER_LINES = "This would fill other bank lines than you saw. Here is what it fills now.";
export const RULES_MOVED = "The rules changed while this was being saved, so nothing was changed. Try again.";

export type RuleAnswer =
  { status: 200; body: RuleSaved } | { status: Refusal["status"] | 400 | 502; body: RuleRefused };

/** What became of the lines, by the letters that name each. */
export interface Outcome {
  planned: PlannedRule;
  /** Left alone by the write path: filled or moved in the moment since the plan. */
  refused: Set<string>;
  /** Not written, since a write failed. */
  failed: Set<string>;
  /** In a write that failed without a clear no from Google: it may have landed. */
  unsure: Set<string>;
  /** The problem kept of a write that failed. */
  problemId?: string;
  /** The Change an undo of this save takes back; "" while there is none. */
  change: string;
}

/** Carries out the change a request's body asks for, and gives the whole answer. It never throws. */
export async function changeRule(app: ActionApp, body: unknown): Promise<RuleAnswer> {
  const change = changeIn(body);
  const confirmed = confirmedIn((body as { digest?: unknown } | null)?.digest);
  if (change === null || confirmed === null) return { status: 400, body: { error: NOT_A_RULE_CHANGE } };
  /** Set once the rule is in: a line that changed in the moment since makes the action's own answer a 409 all the same. */
  let saved = null as Outcome | null;
  /** The Change of an earlier click that wrote the rule, when this one finds it as asked. */
  let earlier = "";

  const result = await singleAction<PlannedRule, Outcome>(app, {
    why: "The admin changed a rule",
    click: "Changing a rule",
    opens: RULE_BOOK_TABS,
    check: async (work) => {
      const plan = await planChange(work, change, { again: true });
      if ("refuse" in plan) return plan;
      const planned = asConfirmed(plan.go, confirmed);
      if (planned === null) {
        const answer: RuleRefused = { error: OTHER_LINES, preview: previewOf(plan.go) };
        return { refuse: { status: 409, body: { ...answer } } };
      }
      earlier =
        planned.cells.length > 0
          ? ""
          : changeThatMade(await readGroups(work.ports, work.program, work.targets), change);
      const cells = [...planned.cells, ...planned.alsoSeen];
      return { go: planned, seen: cells.map((c) => ({ ...c, where: "Tool spreadsheet" as const })) };
    },
    write: async (work, planned) => {
      const made = planned.cells.length > 0 ? await writeRule(work, planned.cells, whyOf(change)) : earlier;
      const outcome: Outcome = { planned, refused: new Set(), failed: new Set(), unsure: new Set(), change: made };
      saved = outcome;
      try {
        await fillLines(work, planned, outcome);
      } catch (err) {
        const at = { logged: work.ports.rowsLogged(), program: work.program };
        outcome.problemId = app.problems.clickFailed(err, "Changing a rule", at).id;
        app.opts.log(`Filling a rule's bank lines: ${app.problems.forLog(outcome.problemId, err)}`);
        app.dropPorts(work.program);
      }
      return outcome;
    },
  });

  if (result.status === 200) return { status: 200, body: savedOf(result.value, confirmed.names) };
  if (saved !== null) return { status: 200, body: savedOf(saved, confirmed.names) };
  if (result.status === 502) {
    const { error, problemId } = result.body;
    return { status: 502, body: { error, problemId } };
  }
  // The rule tab changed between the plan and the write. The cells that did hold the sheet's own text: they never go out.
  if ("changed" in result.body) {
    const rule = await ruleAgain(app, change);
    return { status: 409, body: { error: RULES_MOVED, ...(rule === undefined ? {} : { rule }) } };
  }
  return { status: result.status, body: result.body };
}

/** Writes the rule's cells as the action's Change under the key `rule`, and gives that Change's ID. */
export async function writeRule(
  { ports, targets, overwrite }: WriteWork & { overwrite: AdminOverwrite },
  cells: PlannedRule["cells"],
  why: string,
): Promise<string> {
  const tool = await ports.openSheets(targets.tool);
  const ids = new Map((await tool.listTabs()).map((t) => [t.title, t.sheetId]));
  // As text always, so none is read as a formula.
  const requests = cells.map((c) => buildUpdateCellsRequest(ids.get(c.tab)!, c));
  const write = async (changeId: () => string) => {
    await tool.batchUpdate(requests);
    return changeId();
  };
  return ports.under("rule", why, write, overwrite);
}

/** One write for each month tab, in the sheet's order. What isn't written when one fails is in `failed`. */
export async function fillLines(
  { ports, sheets }: WriteWork,
  planned: Pick<PlannedRule, "fills" | "bankText">,
  outcome: Omit<Outcome, "planned">,
): Promise<void> {
  const tabs = [...Map.groupBy(planned.fills, (f) => f.line.on).entries()];
  for (const { line } of planned.fills) outcome.failed.add(line.id);
  for (const [tab, fills] of tabs) {
    const toFill = fills.flatMap(({ line, cells }) =>
      cells.map(({ col }): SeenCell => ({ tab: tab.title, row: line.rowIndex, col, seen: "", holdsNothing: true })),
    );
    const seen = adminOverwrite([...tab.headers, ...fills.flatMap((f) => f.line.words), ...toFill]);
    const keyOf = ({ line }: LineFill): string => `rule:${tab.title}:${line.rowIndex}`;
    const whyFilled = ({ cells }: LineFill): string =>
      `${cells.map((c) => c.column).join(" and ")} from the vendor rule: ${planned.bankText}`;
    for (const f of fills) ports.assign(keyOf(f), whyFilled(f), { cells: [{ tab: tab.title, row: f.line.rowIndex }] });
    const before = ports.refused().length;
    try {
      await ports.seeing(seen, () => sheets.writeCells(tab.sheetId, fills.flatMap(writesOf)));
    } catch (err) {
      // The per-minute limit may have refused only the read after the write. The wrapper has it as its error's cause.
      const isLimit = isRateLimited(err) || isRateLimited((err as Error).cause);
      if (isLimit || !refusedByGoogle(err)) {
        for (const { line } of fills) {
          outcome.failed.delete(line.id);
          outcome.unsure.add(line.id);
        }
      }
      throw err;
    }
    const rows = new Set(
      ports
        .refused()
        .slice(before)
        .map((r) => r.row - 1),
    );
    for (const { line } of fills) {
      outcome.failed.delete(line.id);
      if (rows.has(line.rowIndex)) outcome.refused.add(line.id);
    }
    const written = fills.find(({ line }) => !rows.has(line.rowIndex));
    if (outcome.change === "" && written !== undefined)
      outcome.change = await ports.under(keyOf(written), whyFilled(written), async (changeId) => changeId());
  }
}

/**
 * The admin's newest click that made this same change to the rule and still stands, by the log; "" for none. A rule saved
 * as it was shown asks for no change to it, only for its lines, so no earlier click is this one's.
 */
function changeThatMade(log: LogGroups, change: RuleChange): string {
  if (change.do === "edit") {
    const was = change.rule.shows as Partial<Record<string, string>>;
    if (Object.entries(change.fields).every(([column, text]) => text === was[column])) return "";
  }
  return standingChange(log, whyOf(change));
}

/** The newest Change of the tool spreadsheet with this Why that nobody undid, from this Run ID on; "" for none. */
export function standingChange({ changes }: LogGroups, why: string, from = ""): string {
  const made = [...changes.values()].findLast(
    (c) =>
      c.why === scrubBankIds(why) &&
      c.undoneBy.length === 0 &&
      c.rows[0]!.where === "Tool spreadsheet" &&
      c.run >= from,
  );
  return made?.id ?? "";
}

function writesOf({ line, cells }: LineFill) {
  return cells.map(({ col, text }) => ({ row: line.rowIndex, col, value: { kind: "text" as const, text } }));
}

/**
 * Counts the preview's lines by what became of each. A line that holds what the rule gives it counts as filled, whoever
 * filled it: the same request before, or a person.
 */
function savedOf(
  { planned, refused, failed, unsure, change, problemId }: Outcome,
  confirmed: ReadonlySet<string>,
): RuleSaved {
  const written = new Set(planned.fills.flatMap(namesOf));
  const counts = { filled: 0, leftAlone: 0, notFilled: 0, notSure: 0 };
  /** Of those left alone, the ones nobody touched: the rules changed, and give them something else now, or nothing. */
  let byRules = 0;
  for (const [line, names] of Map.groupBy(confirmed, lineOfName)) {
    const left = names.filter((n) => !written.has(n) && !planned.held.has(n));
    if (unsure.has(line)) counts.notSure++;
    else if (failed.has(line)) counts.notFilled++;
    else if (!refused.has(line) && left.length === 0) counts.filled++;
    else {
      counts.leftAlone++;
      if (!refused.has(line) && left.every((n) => isStillEmpty(planned, n))) byRules++;
    }
  }
  const says = saysOf(counts, byRules, planned.withheld);
  const named = { ...(change === "" ? {} : { change }), ...(problemId === undefined ? {} : { problemId }) };
  return { saved: true, ...counts, says, ...named };
}

export function saysOf(
  { filled, leftAlone, notFilled, notSure }: Omit<RuleSaved, "saved" | "says" | "change">,
  byRules: number,
  withheld: string | null,
): string | null {
  const lines = (n: number) => plural(n, "bank line");
  const changed = leftAlone - byRules;
  const unfilled = `${lines(byRules)} ${byRules === 1 ? "wasn't" : "weren't"} filled`;
  const stay = changed === 1 ? "it stays as it is" : "they stay as they are";
  const says = [
    ...(filled > 0 ? [`${lines(filled)} ${filled === 1 ? "is" : "are"} filled as this rule says.`] : []),
    ...(changed > 0 ? [`${lines(changed)} changed since you looked, so ${stay}.`] : []),
    // Sending it again gives the same answer, so it asks for a new preview.
    ...(byRules > 0
      ? [`The rules changed since you looked, so ${unfilled}. Open this rule again to see what it fills now.`]
      : []),
    ...(notSure > 0 ? [`It isn't known whether ${lines(notSure)} ${notSure === 1 ? "was" : "were"} filled.`] : []),
    ...(notFilled > 0 ? [`${lines(notFilled)} couldn't be filled.`] : []),
    ...(notSure + notFilled > 0 ? ["Try again to finish the rest."] : []),
    ...(withheld === null ? [] : [withheld]),
  ];
  return says.length === 0 ? null : says.join(" ");
}

const DID = { add: "added", edit: "changed", "turn off": "turned off", "turn on": "turned on" } as const;
const KIND = { Vendors: "vendor", Credits: "credit", Tags: "tag" } as const;

/** The log's Why: "The admin added the vendor rule: EXAMPLE BOOKS". The log takes any bank identifier out of it. */
function whyOf(change: RuleChange): string {
  const now = { ...("rule" in change ? change.rule.shows : {}), ...("fields" in change ? change.fields : {}) };
  const text = now as Partial<Record<string, string>>;
  const name = text["Bank text starts with"] ?? text.Tag ?? (text["Counterparty starts with"] || text["Text contains"]);
  return `The admin ${DID[change.do]} the ${KIND[change.tab]} rule: ${(name ?? "").trim()}`;
}

/** The rule as it is now, or nothing when it can't be read: that is support's to know, and the refusal comes first. */
async function ruleAgain(app: ActionApp, change: RuleChange): Promise<RuleRefused["rule"]> {
  const program = app.settings.latest();
  try {
    const deps = app.runDeps(program);
    return await ruleNow({ ports: deps.unlogged, targets: deps.targets(), program }, change);
  } catch (err) {
    app.dropPorts(program);
    app.opts.log(`Reading a rule again: ${app.problems.errorLine(err)}`);
    return undefined;
  }
}
