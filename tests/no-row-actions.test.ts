import { describe, expect, it } from "vitest";
import {
  NO_ROW_ORDER,
  type NoRowAction,
  type NoRowActionId,
  noRowActions,
  type NoRowContext,
  preselected,
} from "../src/shared/no-row/actions";

const CONTEXT: NoRowContext = { holds: {}, rowsToPick: 3, filledRowsWithFile: 2, otherWaitingScans: 1 };
const ctx = (over: Partial<NoRowContext> = {}): NoRowContext => ({ ...CONTEXT, ...over });

/** A stand-in for 65b's Cash Receipt: preselected when Holds says cash. */
const CASH: NoRowAction = {
  id: "cash-receipt",
  preselect: (c) => c.holds.cash === true,
  available: () => ({ ok: true }),
};

const byId = (actions: readonly NoRowAction[], id: NoRowActionId): NoRowAction => actions.find((a) => a.id === id)!;

describe("noRowActions", () => {
  it("lists the six actions in #36's order, without Cash Receipt until 65b registers it", () => {
    expect(NO_ROW_ORDER).toEqual(["wait", "cash-receipt", "personal-card", "not-business", "pick-row", "copy", "part"]);
    expect(noRowActions().map((a) => a.id)).toEqual([
      "wait",
      "personal-card",
      "not-business",
      "pick-row",
      "copy",
      "part",
    ]);
  });

  it("puts an extra action in its slot", () => {
    expect(noRowActions([CASH]).map((a) => a.id)).toEqual(NO_ROW_ORDER);
  });

  it("refuses an unknown id, and an id already taken", () => {
    const unknown = { ...CASH, id: "cash" as NoRowActionId };
    expect(() => noRowActions([unknown])).toThrow(/cash/);
    expect(() => noRowActions([{ ...CASH, id: "wait" }])).toThrow(/wait/);
    expect(() => noRowActions([CASH, CASH])).toThrow(/cash-receipt/);
  });
});

describe("preselected", () => {
  it("is Copy of a Filed Receipt when Holds names the row it copies", () => {
    expect(preselected(noRowActions([CASH]), ctx({ holds: { copyOf: "row:abc" } }))).toBe("copy");
  });

  it("is Cash Receipt when Holds says cash and Cash Receipt is registered", () => {
    expect(preselected(noRowActions([CASH]), ctx({ holds: { cash: true } }))).toBe("cash-receipt");
  });

  it("is Wait for the Bank when Holds says cash but Cash Receipt isn't registered", () => {
    expect(preselected(noRowActions(), ctx({ holds: { cash: true } }))).toBe("wait");
  });

  it("is Wait for the Bank otherwise", () => {
    expect(preselected(noRowActions([CASH]), ctx())).toBe("wait");
  });
});

describe("available", () => {
  it("always offers Wait for the Bank, Personal Card and Not Business", () => {
    const nothing = ctx({ rowsToPick: 0, filledRowsWithFile: 0, otherWaitingScans: 0 });
    for (const id of ["wait", "personal-card", "not-business"] as const)
      expect(byId(noRowActions(), id).available(nothing)).toEqual({ ok: true });
  });

  it("offers Pick a Row only with an open bank line to pick", () => {
    const pick = byId(noRowActions(), "pick-row");
    expect(pick.available(ctx())).toEqual({ ok: true });
    expect(pick.available(ctx({ rowsToPick: 0 }))).toEqual({ ok: false, why: "No bank line is open to pick." });
  });

  it("offers Copy of a Filed Receipt with the row it copies, or with a filed receipt to name", () => {
    const copy = byId(noRowActions(), "copy");
    expect(copy.available(ctx({ filledRowsWithFile: 0, holds: { copyOf: "row:abc" } }))).toEqual({ ok: true });
    expect(copy.available(ctx())).toEqual({ ok: true });
    expect(copy.available(ctx({ filledRowsWithFile: 0 }))).toEqual({
      ok: false,
      why: "No bank line has a filed receipt yet.",
    });
  });

  it("offers Part of Another Receipt only with another scan waiting", () => {
    const part = byId(noRowActions(), "part");
    expect(part.available(ctx())).toEqual({ ok: true });
    expect(part.available(ctx({ otherWaitingScans: 0 }))).toEqual({
      ok: false,
      why: "No other scan is waiting in the inbox.",
    });
  });
});
