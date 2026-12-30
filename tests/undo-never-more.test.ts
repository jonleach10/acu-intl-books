// Among equal bank lines undo may keep a change it used to undo, and never write what it didn't: this holds it to the rule
// from before (helpers/undo-by-number.ts), in the cases where keeping one change could have let another write, and in drawn
// months. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { LogGroups } from "../src/shared/log/read";
import { planUndo, type UndoNow, type UndoPlan } from "../src/shared/undo/plan";
import { drawWorld, play } from "./helpers/equal-line-worlds";
import { forAll, forAllAsync } from "./helpers/property";
import { planUndo as planByNumber } from "./helpers/undo-by-number";
import { drawMonth, lineOf, LoggedMonth } from "./helpers/undo-log-worlds";

const coffee = (receipt = "") => lineOf("05.10.2026", "Demo Cafe", "€3.50", receipt);
const shop = () => lineOf("01.10.2026", "Demo Shop", "€9.00");

const writes = ({ steps }: Pick<UndoPlan, "steps">) =>
  steps.map((s) =>
    s.kind === "cell" ? JSON.stringify([s.change, s.tab, s.row, s.col, s.value]) : JSON.stringify([s.change, s.kind]),
  );
/** What both rules write, and why the one of now keeps the rest. */
const both = (ids: readonly string[], groups: LogGroups, now: UndoNow) => {
  const changes = ids.map((id) => groups.changes.get(id)!);
  const plan = planUndo(changes, groups, now);
  return {
    before: writes(planByNumber(changes, groups, now)),
    after: writes(plan),
    kept: plan.kept.map((k) => k.reason.kind),
  };
};
const ofMonth = (month: LoggedMonth, ids: readonly string[]) => both(ids, month.log(), month.now());

describe("keeping one change never lets another write", () => {
  it("clears no equal line, when a run marked one and then corrected its vendor", () => {
    const own = coffee();
    // One coffee was marked by hand, and there is a real bakery line, so the correction is kept.
    const month = new LoggedMonth(own, coffee("N/A"), lineOf("05.10.2026", "Demo Bakery", "€3.50"));
    const run = month.run(
      [{ line: own, column: "Receipt", to: "N/A" }],
      [{ line: own, column: "Vendor", to: "Demo Bakery" }],
    );

    expect(ofMonth(month, run)).toMatchObject({ after: [], kept: ["rows alike", "rows alike"] });
  });

  it("leaves a line alone that it left alone before, when the same run corrected the other one's vendor", () => {
    const [first, second] = [coffee(), lineOf("05.10.2026", "Demo Bakery", "€3.50")];
    const month = new LoggedMonth(first, second);
    const run = month.run(
      [{ line: first, column: "Receipt", to: "N/A" }],
      [{ line: second, column: "Vendor", to: "Demo Cafe" }],
    );
    month.run([{ line: second, column: "Receipt", to: "N/A" }]);
    const { before, after } = ofMonth(month, run);

    expect(before).toEqual([expect.stringContaining("Demo Bakery")]);
    expect(after).toEqual([]);
  });

  it("leaves a scan where it is, while an equal line shows it again by hand", () => {
    const [first, other] = [coffee(), shop()];
    const month = new LoggedMonth(first, coffee(), other);
    month.undo(month.run([{ line: first, column: "Receipt", to: "scan-1" }]));
    const filed = month.run([{ line: other, column: "Receipt", to: "scan-1" }]);
    expect(ofMonth(month, filed).after).toHaveLength(2);
    month.byHand(first, "Receipt", "scan-1");

    expect(ofMonth(month, filed)).toEqual({ before: [], after: [], kept: ["file maybe in use"] });
  });

  it("leaves a mark that a later change set again, though that one's line has two names in the log", () => {
    const [first, second, kiosk] = [coffee(), coffee(), lineOf("05.10.2026", "Demo Kiosk", "€3.50")];
    const month = new LoggedMonth(first, second, kiosk);
    const mark = month.run([{ line: first, column: "Receipt", to: "N/A" }]);
    const markAndFill = (line: typeof first) => [
      { line, column: "Receipt" as const, to: "N/A" },
      { line, column: "Category" as const, to: "Food" },
    ];
    month.run(markAndFill(second));
    const corrected = month.run([{ line: first, column: "Vendor", to: "Demo Bakery" }]);
    month.byHand(first, "Receipt", "");
    // Logged on a bakery line, whose words another line has by now, and this one's are a coffee's again.
    month.run(markAndFill(first));
    month.undo(corrected);
    month.byHand(kiosk, "Vendor", "Demo Bakery");
    month.run([{ line: first, column: "Category", to: "Travel" }]);

    expect(ofMonth(month, mark)).toEqual({ before: [], after: [], kept: ["rows alike"] });
  });
});

describe("whatever happened to the month", () => {
  const compare = () => {
    const seen = { same: 0, fewer: 0 };
    return {
      seen,
      check(ids: readonly string[], groups: LogGroups, now: UndoNow) {
        const { before, after } = both(ids, groups, now);
        expect(before).toEqual(expect.arrayContaining(after));
        if (before.length > 0) seen[after.length < before.length ? "fewer" : "same"]++;
      },
    };
  };
  /** Every change alone, and every run whole. */
  const asked = (runs: readonly string[][]) => [...runs.flat().map((id) => [id]), ...runs.filter((r) => r.length > 1)];

  it("writes nothing it didn't, with vendors corrected and receipts filed", { timeout: 60_000 }, () => {
    const { seen, check } = compare();
    forAll({ seed: 5865, runs: 4000 }, drawMonth, ({ month, runs }) => {
      const [groups, now] = [month.log(), month.now()];
      for (const ids of asked(runs)) check(ids, groups, now);
    });
    expect(seen.fewer).toBeGreaterThan(300);
    expect(seen.same).toBeGreaterThan(300);
  });

  it("writes nothing it didn't, with lines sorted and undos broken off", { timeout: 60_000 }, async () => {
    const { seen, check } = compare();
    await forAllAsync({ seed: 5864, runs: 500 }, drawWorld(true), async (world) => {
      const { month, runs } = await play(world);
      const groups = await month.log();
      for (const ids of asked(runs)) check(ids, groups, month.now());
    });
    expect(seen.fewer).toBeGreaterThan(300);
    expect(seen.same).toBeGreaterThan(300);
  });
});
