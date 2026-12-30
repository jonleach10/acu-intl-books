// A property of the Cash tab's writer and its undo: over many made-up tabs, whatever payments and withdrawals are added and
// undone, every balance is what the lines above it give, and no cell of another line is changed. The expected tab is worked
// out here line by line, in whole cents, with none of the writer's own code. Synthetic data only.

import { describe, expect, it } from "vitest";
import { formatMoney } from "../src/shared/money";
import {
  addLines,
  type CashWorld,
  cashWorld,
  fileCash,
  gridOf,
  lineShown,
  madeAsk,
  shown,
  type Typed,
  typeLine,
  undoCash,
  withdrawal,
} from "./helpers/cash-world";
import { forAllAsync, type Gen } from "./helpers/property";

const day = (g: Gen): string => `${String(g.int(1, 9)).padStart(2, "0")}.10.2026`;
const VENDORS = ["Example Kiosk", "Example Arts", "Example Florist"];
/** So that some payments fit a line that is there. */
const OFTEN = [840, 1250];

const drawLine = (g: Gen): Typed => {
  const kind = g.pick(["withdrawal", "payment", "payment", "fee"] as const);
  return { kind, date: day(g), vendor: g.pick(VENDORS), amount: g.pick([g.int(1, 30_000), g.pick(OFTEN)]) };
};

type Act =
  | { pay: Typed }
  | { take: { date: string; amount: number; fee: number; times: number } }
  | { undo: number }
  | { type: Typed }
  /** Google refuses a withdrawal's line, a person may type the very same one, and the refused one is undone. */
  | { lose: Typed; isTyped: boolean };

const drawAct = (g: Gen): Act => {
  const kind = g.pick(["pay", "pay", "take", "undo", "undo", "undo", "type", "lose"] as const);
  if (kind === "undo") return { undo: g.int(0, 3) };
  if (kind === "lose") {
    const line = { kind: "withdrawal" as const, date: day(g), vendor: VENDORS[0]!, amount: g.int(5_000, 60_000) };
    return { lose: { ...line, receipt: g.pick(["", "N/A"]) }, isTyped: g.pick([true, true, false]) };
  }
  if (kind === "take") {
    // Two of one amount in a day are ordinary, and nothing but their rows tells them apart.
    const [amount, fee, times] = [g.int(5_000, 60_000), g.pick([0, 0, 111, 444]), g.int(1, 2)];
    return { take: { date: day(g), amount, fee, times } };
  }
  return kind === "pay" ? { pay: { ...drawLine(g), kind: "payment" } } : { type: drawLine(g) };
};

/** A line of the tab as it should be, and the Change that added it; null for one a person typed. */
interface Expected {
  line: Typed;
  change: string | null;
}

/** The lines with the balance each should show, added up from the top. */
function expectedOn(lines: readonly Expected[]): string[][] {
  let balance = 0;
  return lines.map(({ line, change }, i) => {
    const amount = line.amount as number;
    balance = i === 0 ? amount : balance + (line.kind === "withdrawal" ? amount : -amount);
    return lineShown(line, balance, change !== null && line.kind === "payment" ? "receipt" : line.receipt);
  });
}

const words = ({ line }: Expected): string => `${line.vendor}, ${line.date}, ${formatMoney(line.amount as number)}`;

describe("a Cash tab after any run of adds and undos", () => {
  it("has every balance right, and no other line touched", { timeout: 120_000 }, async () => {
    const seen = {
      lost: 0,
      paid: 0,
      onTyped: 0,
      notFiled: 0,
      taken: 0,
      undone: 0,
      keptForLater: 0,
      reused: 0,
      equalUndone: 0,
    };
    const draw = (g: Gen) => ({
      first: { ...drawLine(g), kind: "withdrawal" as const },
      lines: g.array(0, 4, drawLine),
      acts: g.array(4, 12, drawAct),
    });
    await forAllAsync({ seed: 6502, runs: 400 }, draw, async ({ first, lines, acts }) => {
      const w: CashWorld = await cashWorld([first, ...lines]);
      const tab: Expected[] = [first, ...lines].map((line) => ({ line, change: null }));
      let height = gridOf(w).length;
      let made = 0;
      for (const act of acts) {
        const before = structuredClone(gridOf(w));
        const was = tab.length;
        if ("type" in act) {
          await typeLine(w, act.type);
          tab.push({ line: act.type, change: null });
        } else if ("lose" in act) {
          w.sheets.throwOnBatch = Object.assign(new Error("Google says no"), { status: 500 });
          const lost = await addLines(w, [withdrawal(act.lose.date, act.lose.amount as number, act.lose.vendor)]);
          w.sheets.throwOnBatch = null;
          // It may be on the tab already, as a line somebody typed.
          if (lost.is === "done") continue;
          if (lost.is !== "part") throw new Error(JSON.stringify(lost));
          if (act.isTyped) {
            await typeLine(w, act.lose);
            tab.push({ line: act.lose, change: null });
          }
          expect(await undoCash(w, lost.change!)).toBeNull();
          seen.lost++;
        } else if ("pay" in act) {
          // Each its own PDF. Where a line fits already, the plan is another, and nothing is chosen.
          const ask = madeAsk(act.pay, {
            document: { is: "made", pdf: Buffer.from(`Record ${made++}`), record: "cash-payment" },
          });
          const { plan, filed } = await fileCash(w, ask);
          if (plan.ok && plan.outcome.kind === "new") {
            if (filed?.is !== "done") throw new Error(JSON.stringify(filed));
            tab.push({ line: act.pay, change: filed.change });
            seen.paid++;
          } else if (filed?.is === "done") {
            // On a payment line somebody typed: only its receipt is new.
            const on = tab.find((_, row) => hasReceipt(gridOf(w), row) && !hasReceipt(before, row))!;
            expect(on.change).toBeNull();
            on.line = { ...on.line, receipt: "receipt" };
            seen.onTyped++;
          } else seen.notFiled++;
        } else if ("take" in act) {
          const { date, amount, fee, times } = act.take;
          const bank = Array.from({ length: times }, () => withdrawal(date, amount, VENDORS[0]));
          const added = await addLines(w, bank, { fees: { [amount]: fee } });
          if (added.is !== "done") throw new Error(JSON.stringify(added));
          const line = { date, vendor: VENDORS[0]!, receipt: "N/A" };
          const { change } = added;
          // Any of them may be on the tab already, as a line somebody typed: a card fee's line goes by its date alone.
          for (const [, , , , details] of shown(w).slice(was))
            tab.push(
              details === "CARD FEE"
                ? { line: { ...line, kind: "fee", amount: fee }, change }
                : { line: { ...line, kind: "withdrawal", amount }, change },
            );
          expect(tab).toHaveLength(was + added.added);
          seen.taken += added.added;
        } else {
          const changes = [...new Set(tab.flatMap((e) => e.change ?? []))];
          const change = changes.at(-1 - act.undo);
          if (change === undefined) continue;
          const its = tab.filter((e) => e.change === change);
          const isLast = tab.slice(-its.length).every((e) => e.change === change);
          const why = await undoCash(w, change);
          if (why === null) {
            expect(isLast).toBe(true);
            if (its.some((e) => tab.some((other) => other !== e && words(other) === words(e)))) seen.equalUndone++;
            tab.splice(-its.length);
            seen.undone++;
          } else {
            expect(isLast).toBe(false);
            expect(why).toContain(words(tab.at(-1)!));
            seen.keptForLater++;
          }
        }
        expect(shown(w)).toEqual(expectedOn(tab));
        // Nothing of the lines that were there before is another, to the last format and link.
        const kept = Math.min(was, tab.length);
        const isReceiptOnly = "pay" in act && tab.length === was;
        if (!isReceiptOnly) expect(gridOf(w).slice(0, kept)).toEqual(before.slice(0, kept));
        if (tab.length > was && gridOf(w).length === height) seen.reused++;
        height = gridOf(w).length;
      }
    });
    // Each case came up, and not by a hair.
    for (const [name, times] of Object.entries(seen)) expect(times, name).toBeGreaterThan(10);
  });
});

const hasReceipt = (grid: ReturnType<typeof gridOf>, row: number): boolean =>
  (grid[row]?.[6]?.chipUris.length ?? 0) > 0;
