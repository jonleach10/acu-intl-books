// Properties of planRuleChange, on drawn rule tabs as people leave them: gaps, odd spaces and capitals, columns in any
// order, lines above the header, flag-only and turned-off rows, and in the second half rows nobody can read. Whatever
// the change, the changed tabs read with no new error, and undoing it gives the tabs back. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import { planRuleChange, type RuleChange, type RulePlan, type RulesNow, withCells } from "../src/shared/rules/edit";
import { ruleBook } from "../src/shared/rules/load";
import { GRID, RULE_HEADERS, type RuleTab } from "../src/shared/rules/read";
import { ruleLines } from "../src/shared/rules/rows";
import type { CellInfo } from "../src/shared/sheet-cells";
import { forAll, type Gen } from "./helpers/property";
import { type Rows, rulesNow } from "./helpers/rule-tabs";

const TABS: RuleTab[] = ["Vendors", "Credits", "Tags"];
const TODAY = parseDate("23.12.2026");
const RUNS = 1500;

const TEXTS = ["EXAMPLE BOOKS", "EXAMPLE BOOKSHOP", "EXAMPLE CAFE", "EXAMPLE CLINIC", "EXAMPLE PAYER"];
const DEBIT = ["Books", "Supplies", "Travel", "books "];
const CREDIT = ["Refunds", "Other income", "Travel"];
const MONTHS = ["", "", "Sep, Oct", "9,10", "september", " 1 , Feb"];
const WRONG = ["Novels", "Old", "DE00123456781234567890", "Spring", "a, b", "13", "maybe", ""];

/** The text as somebody might type it. */
const typed = (g: Gen, text: string): string =>
  g.pick([text, text, text, text.toLowerCase(), ` ${text}`, text.replace(" ", "  ")]);

type Row = Record<string, string>;

/** A readable row, or an empty one: its Categories spelled as the Categories tab spells them. */
function drawRow(g: Gen, tab: RuleTab, vendorTexts: readonly string[]): Row {
  if (g.bool(0.15)) return {};
  const off: Row = g.bool(0.25) ? { "Turned off on": "01.10.2026" } : {};
  const debit = g.pick(["", "Books", "Supplies", "Travel", "Old"]);
  const credit = g.pick(["Refunds", "Other income", "Travel"]);
  if (tab === "Vendors") {
    const text = { "Bank text starts with": typed(g, g.pick(TEXTS)) };
    if (g.bool(0.2)) return { ...text, "Don't offer again": g.pick(["Yes", "yes"]), ...off };
    const flags: Row = g.bool(0.2) ? { "Never send to Claude": "Yes" } : {};
    const more: Row = g.bool() ? { "Credit category": credit } : {};
    return { ...text, Vendor: g.pick(["Example", "Example Two"]), Category: debit, ...more, ...flags, ...off };
  }
  if (tab === "Credits") {
    const by = g.pick(["Counterparty starts with", "Text contains"]);
    return { [by]: typed(g, g.pick(TEXTS)), Category: credit, ...off };
  }
  const rule: Row =
    vendorTexts.length > 0 && g.bool(0.7) ? { "Vendor rule": typed(g, g.pick(vendorTexts).trim()) } : {};
  return { Tag: g.pick(["Events", "Term 1", "events"]), ...rule, Months: g.pick(MONTHS), ...off };
}

interface World {
  rows: Record<RuleTab, Row[]>;
  /** Rows above the header, by tab, and whether the columns are the other way round. */
  above: Record<RuleTab, number>;
  reversed: boolean;
}

function drawWorld(g: Gen, spoilt: boolean): World {
  const rows: World["rows"] = { Vendors: [], Credits: [], Tags: [] };
  for (const tab of TABS) {
    const seen = new Set<string>();
    const texts = rows.Vendors.map((r) => r["Bank text starts with"] ?? "").filter((t) => t !== "");
    for (const row of g.array(0, 6, (h) => drawRow(h, tab, texts))) {
      // One row for each key, so the tabs start with no error.
      const by = ["Bank text starts with", "Counterparty starts with", "Text contains", "Tag", "Vendor rule"];
      const key = by.map((c) => (row[c] ?? "").replace(/\s+/g, " ").trim().toLowerCase()).join("|");
      if (key !== "||||" && seen.has(key)) continue;
      seen.add(key);
      rows[tab].push(row);
    }
    if (spoilt) {
      for (const row of rows[tab])
        if (g.bool(0.3)) row[g.pick<string>(RULE_HEADERS[tab])] = g.pick([...WRONG, ...TEXTS]);
      if (rows[tab].length > 0 && g.bool(0.2)) rows[tab].push({ ...g.pick(rows[tab]) });
    }
  }
  const above = { Vendors: g.int(0, 2), Credits: g.int(0, 2), Tags: g.int(0, 2) };
  return { rows, above, reversed: g.bool() };
}

function build({ rows, above, reversed }: World): RulesNow {
  const now = rulesNow(rows as Rows, { reversed });
  const under = (tab: RuleTab): CellInfo[][] => [
    ...Array.from({ length: above[tab] }, () => [cell("Rules")]),
    ...now.tabs[GRID[tab]].map((r) => [...r]),
  ];
  return { ...now, tabs: { vendors: under("Vendors"), credits: under("Credits"), tags: under("Tags") } };
}

/** What an admin may give for a column: mostly something that fits it, now and then not. */
function drawField(g: Gen, column: string): string {
  if (g.bool(0.08)) return g.pick(WRONG);
  switch (column) {
    case "Category":
      return g.pick([...DEBIT, ...CREDIT]);
    case "Credit category":
      return g.pick(["", ...CREDIT]);
    case "Months":
      return g.pick(MONTHS);
    case "Tag":
      return g.pick(["Events", "Term 1", "Trip"]);
    case "Vendor":
      return g.pick(["Example", "Example Three"]);
    case "Never send to Claude":
    case "Don't offer again":
      return g.pick(["", "", "Yes"]);
    case "Vendor rule":
      return g.bool(0.3) ? "" : typed(g, g.pick(TEXTS));
    default:
      return typed(g, g.pick([...TEXTS, "EXAMPLE NEW", "EXAMPLE NEWER"]));
  }
}

/** Picks the change once the tabs are there: `pick` chooses the row, and `fields` what is given. */
interface Asked {
  tab: RuleTab;
  do: RuleChange["do"];
  pick: number;
  fields: Row;
}
function drawAsked(g: Gen): Asked {
  const tab = g.pick(TABS);
  const fields: Row = {};
  const kind = g.pick(["add", "edit", "edit", "turn off", "turn on"] as const);
  const creditBy = g.pick(["Counterparty starts with", "Text contains"]);
  for (const column of RULE_HEADERS[tab] as readonly string[]) {
    if (column === "Turned off on" || !g.bool(kind === "add" ? 0.95 : 0.4)) continue;
    const other = column.startsWith("Counterparty") || column.startsWith("Text");
    fields[column] = other && column !== creditBy && g.bool(0.9) ? "" : drawField(g, column);
  }
  return { tab, do: kind, pick: g.int(0, 1000), fields };
}

function changeOf(now: RulesNow, asked: Asked): RuleChange | null {
  const { tab, fields } = asked;
  if (asked.do === "add") return { do: "add", tab, fields } as RuleChange;
  const lines = (ruleLines(tab, now.tabs[GRID[tab]])?.lines ?? []).filter((l) => l.id !== null);
  if (lines.length === 0) return null;
  const line = lines[asked.pick % lines.length]!;
  return { do: asked.do, tab, rule: { id: line.id, shows: line.shows }, fields } as RuleChange;
}

const errorsByRow = (now: RulesNow): Map<string, number> => {
  const count = new Map<string, number>();
  for (const p of ruleBook(now, now.settings).problems)
    if (p.level === "error") count.set(`${p.tab} ${p.row}`, (count.get(`${p.tab} ${p.row}`) ?? 0) + 1);
  return count;
};

/** How many rows say what makes an earlier row of their tab unique. */
const repeats = (now: RulesNow): number =>
  TABS.map((tab) => ruleLines(tab, now.tabs[GRID[tab]])!.lines.flatMap((l) => l.key ?? []))
    .map((keys) => keys.length - new Set(keys).size)
    .reduce((a, b) => a + b, 0);

/** Every filled cell by its place, so a grid that only grew empty cells is the same. */
const filled = (now: RulesNow): string[] =>
  TABS.flatMap((tab) =>
    now.tabs[GRID[tab]].flatMap((r, row) =>
      r.flatMap((c, col) => (c.text.trim() === "" ? [] : [`${tab} ${row} ${col} ${c.text}`])),
    ),
  );

type Planned = Extract<RulePlan, { ok: true }>;
/** The tabs with what each cell showed before put back, as undo puts it back. */
const undone = (now: RulesNow, p: Planned): RulesNow =>
  withCells(
    now,
    p.cells.map((c) => ({ ...c, value: c.seen === "" ? { kind: "clear" } : { kind: "text", text: c.seen } })),
  );

describe.each([
  ["with no error", false],
  ["with rows nobody can read", true],
])("planRuleChange on tabs %s", (_what, spoilt) => {
  const seed = spoilt ? 4701 : 4700;
  const draw = (g: Gen) => ({ world: drawWorld(g, spoilt), asked: drawAsked(g) });

  it("gives tabs that read with no new error, or refuses in words, and undoing it gives the tabs back", () => {
    const made = { add: 0, edit: 0, "turn off": 0, "turn on": 0, refused: 0 };
    forAll({ seed, runs: RUNS }, draw, ({ world, asked }) => {
      const now = build(world);
      const before = errorsByRow(now);
      if (!spoilt) expect([...before]).toEqual([]);
      const change = changeOf(now, asked);
      if (change === null) return;
      const p = planRuleChange(now, change, { today: TODAY });

      if (!p.ok) {
        made.refused++;
        expect(p.refusals.length).toBeGreaterThan(0);
        for (const { sentence } of p.refusals) expect(sentence).toMatch(/^\S.*\.$/);
        expect(JSON.stringify(p)).not.toMatch(/\d{8}/);
        return;
      }
      made[asked.do]++;
      const after = withCells(now, p.cells);
      for (const [row, count] of errorsByRow(after))
        expect([row, count <= (before.get(row) ?? 0)]).toEqual([row, true]);

      // A row that had one error could swap it for a repeat, which the count wouldn't show.
      expect(repeats(after)).toBeLessThanOrEqual(repeats(now));

      // Each cell comes with what it shows, the rest of its row too, and a new rule only takes empty ones. A flag row
      // that is filled in also gets a flag the admin gives, over whatever isn't Yes.
      for (const c of [...p.cells, ...p.alsoSeen])
        expect(c.seen).toBe(now.tabs[GRID[c.tab]][c.row]?.[c.col]?.text ?? "");
      const isWrongFlag = (c: Planned["cells"][number]) =>
        ["Never send to Claude", "Don't offer again"].includes(c.column) && c.seen.trim().toLowerCase() !== "yes";
      if (asked.do === "add") expect(p.cells.filter((c) => c.seen.trim() !== "" && !isWrongFlag(c))).toEqual([]);
      const rows = new Set(p.cells.map((c) => `${c.tab} ${c.row}`));
      // Each row written to, and each tab's header cells.
      const named = [...rows, ...new Set(p.cells.map((c) => c.tab))];
      expect(p.cells.length + p.alsoSeen.length).toBe(
        named.reduce((n, r) => n + RULE_HEADERS[r.split(" ")[0] as RuleTab].length, 0),
      );
      // Only the rule's own row changes, and the tags that name it.
      expect(p.cells.slice(1).filter((c) => c.row !== p.cells[0]!.row && c.column !== "Vendor rule")).toEqual([]);

      expect(filled(after)).not.toEqual(filled(now));
      expect(filled(undone(after, p))).toEqual(filled(now));
    });
    // The drawn cases reach every kind of change, and refusals.
    for (const [kind, count] of Object.entries(made)) expect([kind, count > 40]).toEqual([kind, true]);
  });

  it("gives the tabs back when a rule is turned off and then on, and lists it all the while", () => {
    let turned = 0;
    forAll({ seed: seed + 10, runs: RUNS }, draw, ({ world, asked }) => {
      const now = build(world);
      const off = changeOf(now, { ...asked, do: "turn off" });
      if (off === null || off.do !== "turn off") return;
      const p = planRuleChange(now, off, { today: TODAY });
      if (!p.ok || p.cells[0]!.seen !== "") return;
      const then = withCells(now, p.cells);
      const line = ruleLines(off.tab, then.tabs[GRID[off.tab]])!.lines.find((l) => l.row === p.cells[0]!.row + 1)!;
      expect(line).toMatchObject({ id: off.rule.id, shows: { ...off.rule.shows, "Turned off on": "23.12.2026" } });

      const on = { do: "turn on", tab: off.tab, rule: { id: line.id!, shows: line.shows } } as RuleChange;
      const back = planRuleChange(then, on, { today: TODAY });
      if (!back.ok) throw new Error(back.refusals[0]!.sentence);
      expect(filled(withCells(then, back.cells))).toEqual(filled(now));
      turned++;
    });
    expect(turned).toBeGreaterThan(100);
  });
});
