import { describe, expect, it } from "vitest";
import { cardsCellAfterAdding, personalCardDigits } from "../src/shared/no-row/card";
import { readSettings } from "../src/shared/settings";
import { EMPTY_CELL, type CellInfo } from "../src/shared/sheet-cells";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { planWrite, type WriteContext } from "../src/shared/write-path/plan";

// Synthetic data only: made-up last fours.

describe("personalCardDigits", () => {
  it("takes the reading's card over a typed one", () => {
    expect(personalCardDigits("0007", "1234")).toEqual({ ok: true, card: "0007", from: "reading" });
  });

  it("takes a typed card when the reading has none", () => {
    expect(personalCardDigits(null, "0007")).toEqual({ ok: true, card: "0007", from: "typed" });
    expect(personalCardDigits(null, " 0007 ")).toEqual({ ok: true, card: "0007", from: "typed" });
  });

  it("refuses a typed card that isn't four digits", () => {
    for (const typed of ["12a4", "123", "12345"]) {
      const result = personalCardDigits(null, typed);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.why).toMatch(/four digits/);
    }
  });

  it("with neither, says to type it or choose Not Business", () => {
    const words = "Type the card's last four from the receipt, or choose Not Business.";
    expect(personalCardDigits(null, null)).toEqual({ ok: false, why: words });
    expect(personalCardDigits(null, "  ")).toEqual({ ok: false, why: words });
  });
});

/** A Settings Value cell that holds text. */
const cell = (text: string): CellInfo => ({ ...EMPTY_CELL, text });

describe("cardsCellAfterAdding", () => {
  it("gives the card alone for an empty or blank cell", () => {
    expect(cardsCellAfterAdding(cell(""), "0007")).toEqual({ add: true, text: "0007", overwrite: false });
    expect(cardsCellAfterAdding(cell("   "), "0007")).toEqual({ add: true, text: "0007", overwrite: false });
  });

  it("adds the card after the cell's whole text, as it stands", () => {
    const after = cardsCellAfterAdding(cell("1111,2222"), "0007");
    expect(after).toEqual({ add: true, text: "1111,2222, 0007", overwrite: false });
    if (after.add) expect(after.text.startsWith("1111,2222")).toBe(true);
    expect(cardsCellAfterAdding(cell("1111, 2222"), "0007")).toEqual({
      add: true,
      text: "1111, 2222, 0007",
      overwrite: false,
    });
  });

  it("drops trailing spaces before adding", () => {
    expect(cardsCellAfterAdding(cell("1111, 2222  "), "0007")).toEqual({
      add: true,
      text: "1111, 2222, 0007",
      overwrite: false,
    });
  });

  it("adds nothing for a card already on the list", () => {
    expect(cardsCellAfterAdding(cell("1111, 0007"), "0007")).toEqual({ add: false });
    expect(cardsCellAfterAdding(cell("0007"), "0007")).toEqual({ add: false });
    expect(cardsCellAfterAdding(cell(" 1111 ,0007 "), "0007")).toEqual({ add: false });
    expect(cardsCellAfterAdding({ ...EMPTY_CELL, text: "0007", numberValue: 7 }, "0007")).toEqual({ add: false });
  });
});

describe("cardsCellAfterAdding and the write path, for a Value typed by hand as one card", () => {
  const CONTEXT: WriteContext = {
    run: "20261119-101500-a1b2c3",
    person: "The admin (admin@example.org)",
    via: "app",
    version: "0.1.0",
    time: new Date("2026-11-19T09:15:00.000Z"),
    offsetMinutes: 60,
    where: "Tool spreadsheet",
  };

  /** The Settings write as 64b's route makes it: the admin's overwrite, from the text it read, only when asked for. */
  function write(now: CellInfo, added: { text: string; overwrite: boolean }) {
    return planWrite(
      () => now,
      {
        why: "The admin moved a receipt to Personal cards",
        change: "c-1",
        cells: [{ tab: "Settings", row: 20, col: 1, column: "Value", value: { kind: "text", text: added.text } }],
        ...(added.overwrite
          ? { overwrite: adminOverwrite([{ tab: "Settings", row: 20, col: 1, seen: now.text }]) }
          : {}),
      },
      CONTEXT,
    );
  }

  it("the write path accepts the new Value when the cell holds the number 4321", () => {
    // One card typed by hand: Sheets stores the number 4321 and shows "4321". The write path's append rule takes
    // only a text cell, so the new Value needs the admin's overwrite.
    const now: CellInfo = { ...EMPTY_CELL, text: "4321", numberValue: 4321 };
    const added = cardsCellAfterAdding(now, "0007");
    expect(added).toEqual({ add: true, text: "4321, 0007", overwrite: true });
    if (!added.add) return;
    expect(write(now, added).refused).toEqual([]);
    // Without it, the write path refuses the cell as filled.
    expect(write(now, { ...added, overwrite: false }).refused.map((r) => r.reason)).toEqual(["filled"]);
  });

  it("the write path accepts the appended text cell without an overwrite", () => {
    const now = cell("1111,2222");
    const added = cardsCellAfterAdding(now, "0007");
    expect(added).toEqual({ add: true, text: "1111,2222, 0007", overwrite: false });
    if (!added.add) return;
    expect(write(now, added).refused).toEqual([]);
  });

  it("(control) Settings reads that number cell as a valid Personal cards Value", () => {
    const t = (text: string): CellInfo => ({ ...EMPTY_CELL, text });
    const read = readSettings([
      [t("Setting"), t("Value")],
      [t("Personal cards"), { ...EMPTY_CELL, text: "4321", numberValue: 4321 }],
    ]);
    expect(read.values.personalCards).toEqual(["4321"]);
    expect(read.problems.filter((p) => p.setting === "Personal cards")).toEqual([]);
  });
});
