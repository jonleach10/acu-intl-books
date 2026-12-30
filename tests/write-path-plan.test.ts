// The one write path's rules (#52 §5.2), pure: an empty cell is accepted, a filled one refused unless the admin
// chose to change it and it still shows what the admin saw (stories 19, 20, 94). One log row per accepted cell.
// Synthetic data.

import { describe, expect, it } from "vitest";
import { adminOverwrite, type SeenCell } from "../src/shared/write-path/admin-overwrite";
import { planWrite, type CellChange, type Overwrite, type WriteContext } from "../src/shared/write-path/plan";
import { supportRepair } from "../src/shared/write-path/support-repair";
import { EMPTY_CELL, type CellInfo } from "../src/shared/sheet-cells";

const TAB = "(10) October 2026";

const CONTEXT: WriteContext = {
  run: "20261114-152005-a1b2c3",
  person: "The admin (admin@example.org)",
  via: "app",
  version: "0.1.0",
  time: new Date("2026-11-14T14:20:05.000Z"),
  offsetMinutes: 60,
  where: "Finance sheet",
};

/** The tab as the sheet shows it now: row 3 (0-based 2) has a Category and an empty Receipt. */
function sheet(cells: Record<string, CellInfo>): (tab: string, row: number, col: number) => CellInfo {
  return (tab, row, col) => cells[`${tab}!${row},${col}`] ?? EMPTY_CELL;
}

const RECEIPT: Omit<CellChange, "value"> = {
  tab: TAB,
  row: 2,
  col: 5,
  column: "Receipt",
  rowIs: "02.10.2026 · Demo Shop · €12.50",
};
const CATEGORY: Omit<CellChange, "value"> = { ...RECEIPT, col: 3, column: "Category" };

const filledCategory = { [`${TAB}!2,3`]: { ...EMPTY_CELL, text: "Office" } };

describe("planWrite", () => {
  it("accepts an empty cell and logs it with its old and new values", () => {
    const plan = planWrite(
      sheet({}),
      {
        why: "Marked: bank fee",
        change: "20261114-152005-a1b2c3-1",
        cells: [{ ...RECEIPT, value: { kind: "text", text: "N/A" } }],
      },
      CONTEXT,
    );

    expect(plan.refused).toEqual([]);
    expect(plan.accepted).toHaveLength(1);
    expect(plan.entries).toEqual([
      expect.objectContaining({
        kind: "cell",
        where: "Finance sheet",
        change: "20261114-152005-a1b2c3-1",
        why: "Marked: bank fee",
        tab: TAB,
        row: 3,
        column: "Receipt",
        oldValue: "",
        newValue: "N/A",
        oldExact: { kind: "empty" },
        newExact: { kind: "text", text: "N/A" },
        rowIs: "02.10.2026 · Demo Shop · €12.50",
      }),
    ]);
  });

  it("refuses a filled cell, hand-filled or not, and logs nothing for it", () => {
    const plan = planWrite(
      sheet(filledCategory),
      {
        why: "Category from the vendor",
        change: "c-1",
        cells: [{ ...CATEGORY, value: { kind: "text", text: "Bank Fees" } }],
      },
      CONTEXT,
    );

    expect(plan.accepted).toEqual([]);
    expect(plan.entries).toEqual([]);
    expect(plan.refused).toEqual([{ cell: expect.objectContaining({ column: "Category" }), reason: "filled" }]);
  });

  it("decides each cell of a change on its own", () => {
    const plan = planWrite(
      sheet(filledCategory),
      {
        why: "Filed",
        change: "c-1",
        cells: [
          { ...CATEGORY, value: { kind: "text", text: "Bank Fees" } },
          { ...RECEIPT, value: { kind: "fileChip", uri: "https://drive.google.com/file/d/demo-file-1/view" } },
        ],
      },
      CONTEXT,
    );

    expect(plan.accepted.map((c) => c.column)).toEqual(["Receipt"]);
    expect(plan.refused.map((r) => r.cell.column)).toEqual(["Category"]);
    expect(plan.entries[0]).toMatchObject({ newExact: { kind: "chip", fileId: "demo-file-1" } });
  });

  it("accepts a filled cell the admin chose to change while it still shows what the admin saw", () => {
    const plan = planWrite(
      sheet(filledCategory),
      {
        why: "The admin changed the Category",
        change: "c-1",
        cells: [{ ...CATEGORY, value: { kind: "text", text: "Travel" } }],
        overwrite: adminOverwrite([{ tab: TAB, row: 2, col: 3, seen: "Office" }]),
      },
      CONTEXT,
    );

    expect(plan.refused).toEqual([]);
    expect(plan.entries[0]).toMatchObject({
      oldValue: "Office",
      newValue: "Travel",
      oldExact: { kind: "text", text: "Office" },
    });
  });

  it("refuses the admin's change when the cell changed since the admin looked (story 94)", () => {
    const plan = planWrite(
      sheet(filledCategory),
      {
        why: "The admin changed the Category",
        change: "c-1",
        cells: [{ ...CATEGORY, value: { kind: "text", text: "Travel" } }],
        overwrite: adminOverwrite([{ tab: TAB, row: 2, col: 3, seen: "Supplies" }]),
      },
      CONTEXT,
    );

    expect(plan.accepted).toEqual([]);
    expect(plan.refused).toEqual([
      { cell: expect.objectContaining({ column: "Category" }), reason: "changed since you looked" },
    ]);
  });

  it("refuses a filled cell the admin's choice doesn't name", () => {
    const plan = planWrite(
      sheet(filledCategory),
      {
        why: "The admin changed the Category",
        change: "c-1",
        cells: [{ ...CATEGORY, value: { kind: "text", text: "Travel" } }],
        overwrite: adminOverwrite([{ tab: TAB, row: 7, col: 3, seen: "Office" }]),
      },
      CONTEXT,
    );

    expect(plan.refused.map((r) => r.reason)).toEqual(["filled"]);
  });

  it("counts a cell with only a chip or a link as filled", () => {
    const chip = { [`${TAB}!2,5`]: { ...EMPTY_CELL, chipUris: ["https://drive.google.com/file/d/demo-file-0/view"] } };

    const plan = planWrite(
      sheet(chip),
      { why: "Filed", change: "c-1", cells: [{ ...RECEIPT, value: { kind: "text", text: "N/A" } }] },
      CONTEXT,
    );

    expect(plan.refused.map((r) => r.reason)).toEqual(["filled"]);
  });

  it("logs a hyperlink and a number in their exact forms", () => {
    const plan = planWrite(
      sheet({}),
      {
        why: "Filed",
        change: "c-1",
        cells: [
          { ...RECEIPT, value: { kind: "hyperlink", url: "https://example.org/r/1", label: "Receipt" } },
          { ...CATEGORY, col: 2, column: "Amount", value: { kind: "number", value: 12.5 } },
        ],
      },
      CONTEXT,
    );

    expect(plan.entries.map((e) => e.newExact)).toEqual([
      { kind: "link", url: "https://example.org/r/1", label: "Receipt" },
      { kind: "number", value: 12.5 },
    ]);
    expect(plan.entries.map((e) => e.newValue)).toEqual(["Receipt", "12.5"]);
  });
});

describe("planWrite: the run's own cell", () => {
  const atSign = { ...EMPTY_CELL, text: "@" };
  const link = {
    kind: "hyperlink",
    url: "https://drive.google.com/file/d/demo-file-1/view",
    label: "Demo Shop.pdf",
  } as const;

  it("accepts a write onto a cell this run wrote, while it still holds what that write left there", () => {
    const plan = planWrite(
      sheet({ [`${TAB}!2,5`]: atSign }),
      { why: "Filed", change: "", cells: [{ ...RECEIPT, value: link }], runWrote: () => atSign },
      CONTEXT,
    );

    expect(plan.refused).toEqual([]);
    expect(plan.entries).toEqual([
      expect.objectContaining({ oldValue: "@", oldExact: { kind: "text", text: "@" }, newValue: "Demo Shop.pdf" }),
    ]);
  });

  it("refuses it as filled once someone changed the cell after the run wrote it", () => {
    const plan = planWrite(
      sheet({ [`${TAB}!2,5`]: { ...EMPTY_CELL, text: "see email" } }),
      { why: "Filed", change: "", cells: [{ ...RECEIPT, value: link }], runWrote: () => atSign },
      CONTEXT,
    );

    expect(plan.refused.map((r) => r.reason)).toEqual(["filled"]);
  });

  it("refuses a filled cell the run never wrote", () => {
    const plan = planWrite(
      sheet({ [`${TAB}!2,5`]: atSign }),
      { why: "Filed", change: "", cells: [{ ...RECEIPT, value: link }], runWrote: () => undefined },
      CONTEXT,
    );

    expect(plan.refused.map((r) => r.reason)).toEqual(["filled"]);
  });
});

describe("planWrite: a named cell that is empty now, or that the run itself wrote", () => {
  const named = (seen: string) => [{ tab: TAB, row: 2, col: 3, seen }];
  const reasons = (
    now: string,
    seen: string,
    runWrote?: CellInfo,
    name: (cells: SeenCell[]) => Overwrite = adminOverwrite,
  ) =>
    planWrite(
      sheet({ [`${TAB}!2,3`]: { ...EMPTY_CELL, text: now } }),
      {
        why: "The admin changed the Category",
        change: "c-1",
        cells: [{ ...CATEGORY, value: { kind: "text", text: "Travel" } }],
        overwrite: name(named(seen)),
        runWrote: () => runWrote,
      },
      CONTEXT,
    ).refused.map((r) => r.reason);
  const holds = (text: string): CellInfo => ({ ...EMPTY_CELL, text });

  it("refuses one that was filled when they looked, for the admin's choice and for support's repair", () => {
    expect(reasons("", "Office")).toEqual(["changed since you looked"]);
    expect(reasons(" ", "Office")).toEqual(["changed since you looked"]);
    expect(reasons("", "Office", undefined, supportRepair)).toEqual(["changed since you looked"]);
  });

  it("accepts one that was empty when they looked, spaces aside", () => {
    expect(reasons("", "")).toEqual([]);
    expect(reasons("", " ")).toEqual([]);
    expect(reasons(" ", "")).toEqual([]);
  });

  it("accepts one this run wrote or emptied, while it still holds what that write left there", () => {
    expect(reasons("@", "", holds("@"))).toEqual([]);
    expect(reasons("@", "Office", holds("@"))).toEqual([]);
    expect(reasons("", "Office", EMPTY_CELL)).toEqual([]);
  });

  it("refuses one this run wrote and somebody has changed or emptied since", () => {
    expect(reasons("by hand", "", holds("@"))).toEqual(["changed since you looked"]);
    expect(reasons("by hand", "Office", EMPTY_CELL)).toEqual(["changed since you looked"]);
    expect(reasons("", "Office", holds("@"))).toEqual(["changed since you looked"]);
  });
});

describe("planWrite: support's repair", () => {
  const DATE: Omit<CellChange, "value"> = { ...RECEIPT, col: 0, column: "Date" };
  const wrongYear = { [`${TAB}!2,0`]: { ...EMPTY_CELL, text: "02.10.2025" } };

  it("accepts a filled cell the repair names while it still shows the text the repair planned against", () => {
    const plan = planWrite(
      sheet(wrongYear),
      {
        why: "Repair: year fixed to the tab's year",
        change: "c-1",
        cells: [{ ...DATE, value: { kind: "text", text: "02.10.2026" } }],
        overwrite: supportRepair([{ tab: TAB, row: 2, col: 0, seen: "02.10.2025" }]),
      },
      CONTEXT,
    );

    expect(plan.refused).toEqual([]);
    expect(plan.entries[0]).toMatchObject({
      column: "Date",
      oldValue: "02.10.2025",
      newValue: "02.10.2026",
      oldExact: { kind: "text", text: "02.10.2025" },
    });
  });

  it("refuses the repair as changed since you looked when someone changed the cell after the plan", () => {
    const plan = planWrite(
      sheet({ [`${TAB}!2,0`]: { ...EMPTY_CELL, text: "03.10.2026" } }),
      {
        why: "Repair: year fixed to the tab's year",
        change: "c-1",
        cells: [{ ...DATE, value: { kind: "text", text: "02.10.2026" } }],
        overwrite: supportRepair([{ tab: TAB, row: 2, col: 0, seen: "02.10.2025" }]),
      },
      CONTEXT,
    );

    expect(plan.accepted).toEqual([]);
    expect(plan.refused.map((r) => r.reason)).toEqual(["changed since you looked"]);
  });

  it("still refuses a filled cell the repair doesn't name", () => {
    const plan = planWrite(
      sheet({ ...wrongYear, ...filledCategory }),
      {
        why: "Repair: year fixed to the tab's year",
        change: "c-1",
        cells: [
          { ...DATE, value: { kind: "text", text: "02.10.2026" } },
          { ...CATEGORY, value: { kind: "text", text: "Travel" } },
        ],
        overwrite: supportRepair([{ tab: TAB, row: 2, col: 0, seen: "02.10.2025" }]),
      },
      CONTEXT,
    );

    expect(plan.accepted.map((c) => c.column)).toEqual(["Date"]);
    expect(plan.refused).toEqual([{ cell: expect.objectContaining({ column: "Category" }), reason: "filled" }]);
  });

  it("clears a stray cell it names, logging the text it held", () => {
    const stray = { [`${TAB}!2,7`]: { ...EMPTY_CELL, text: "x" } };
    const plan = planWrite(
      sheet(stray),
      {
        why: "Repair: stray value outside the tab's columns cleared",
        change: "c-1",
        cells: [{ ...RECEIPT, col: 7, column: "H", value: { kind: "clear" } }],
        overwrite: supportRepair([{ tab: TAB, row: 2, col: 7, seen: "x" }]),
      },
      CONTEXT,
    );

    expect(plan.entries[0]).toMatchObject({ oldValue: "x", newValue: "", newExact: { kind: "empty" } });
  });
});
