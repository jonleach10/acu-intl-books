// Undo on the Cash tab once undos are marked: each one names the change it takes back, on every row it logs, and a later
// plan reads those marks. One line changed twice and undone in either order, and lines whose words were taken and given
// back. Through the real write path, on the fakes. Synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import type { LogChange } from "../src/shared/log/read";
import type { CellInfo, CellValue } from "../src/shared/sheet-cells";
import { keptWords } from "../src/shared/undo/words";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { LANDED_DIFFERENTLY } from "../src/shared/write-path/run";
import { type CashRun, cashRun, filled } from "./helpers/cash-log";
import { cashLine } from "./helpers/finance-sheets";
import { DEMO_PROGRAM } from "./helpers/log-rows";
import { forAllAsync, type Gen } from "./helpers/property";

const text = (t: string): CellValue => (t === "" ? { kind: "clear" } : { kind: "text", text: t });
const [VENDOR, AMOUNT, BALANCE, RECEIPT] = [1, 2, 5, 6];

const FIRST = () => cashLine("05.01.2027", "Demo Bank", "€80.00", "CASH WITHDRAW", "", "€80.00");
const KIOSK = () => cashLine("09.01.2027", "Demo Kiosk", "€8.00", "", "CASH PAYMENT drinks", "€72.00");
const BAKERY = () => cashLine("09.01.2027", "Demo Kiosk", "€7.00", "", "CASH PAYMENT", "€65.00");
const KIOSK_IS = "09.01.2027 · Demo Kiosk · €8.00";

/** Undoes one change by itself, as a later click would. Gives the reasons for what it kept. */
async function undoOne(run: CashRun, id: string): Promise<string[]> {
  const plan = await run.plan([(await run.log()).changes.get(id)!]);
  await run.undo(plan);
  return plan.kept.map((k) => k.reason.kind);
}

/** The kiosk's line changed twice, each by a change of its own. */
async function changedTwice(first: [col: number, to: string], second: [col: number, to: string]) {
  const run = await cashRun([FIRST(), KIOSK()]);
  const before = filled(run.grid);
  const ids: string[] = [];
  for (const [col, to] of [first, second]) {
    await run.write(1, col, text(to));
    ids.push((await run.last()).id);
  }
  return { run, before, older: ids[0]!, newer: ids[1]! };
}

describe("a cash line changed twice, each change undone by itself", () => {
  const CASES: [string, [number, string], [number, string]][] = [
    ["its amount twice", [AMOUNT, "€9.00"], [AMOUNT, "€10.00"]],
    ["its balance twice", [BALANCE, "€71.00"], [BALANCE, "€70.00"]],
    ["its receipt, then its amount", [RECEIPT, "N/A"], [AMOUNT, "€9.00"]],
    ["its amount, then its receipt", [AMOUNT, "€9.00"], [RECEIPT, "N/A"]],
    ["its vendor, then its amount", [VENDOR, "Demo Shop"], [AMOUNT, "€9.00"]],
  ];

  it.each(CASES)("%s: the newer first, then the older, puts the line back", async (_what, first, second) => {
    const { run, before, older, newer } = await changedTwice(first, second);
    expect(await undoOne(run, newer)).toEqual([]);
    expect(await undoOne(run, older)).toEqual([]);
    expect(filled(run.grid)).toEqual(before);
  });

  it.each(CASES.slice(0, 3))(
    "%s: the older is kept while the newer stands, and undone after it",
    async (_what, first, second) => {
      const { run, before, older, newer } = await changedTwice(first, second);
      const after = filled(run.grid);
      expect(await undoOne(run, older)).toEqual(["changed by a later change"]);
      expect(filled(run.grid)).toEqual(after);

      expect(await undoOne(run, newer)).toEqual([]);
      expect(await undoOne(run, older)).toEqual([]);
      expect(filled(run.grid)).toEqual(before);
    },
  );

  it("its amount, then its receipt: the older alone goes back, and then the newer is kept, naming that undo", async () => {
    // The receipt was logged for the line as it was then. The undo gave the line other words since.
    const { run, older, newer } = await changedTwice([AMOUNT, "€9.00"], [RECEIPT, "N/A"]);
    expect(await undoOne(run, older)).toEqual([]);
    expect(run.grid[1]!.map((c) => c.text)).toEqual([
      ...KIOSK()
        .map((c) => c.text)
        .slice(0, 6),
      "N/A",
    ]);

    const plan = await run.plan([(await run.log()).changes.get(newer)!]);
    expect(plan.steps).toEqual([]);
    expect(plan.kept.map((k) => keptWords(k.reason, DEMO_PROGRAM))).toEqual([
      "Changed by the admin on 10.01.2027 at 10:00: The admin undid a change",
    ]);
  });
});

describe("the undo of a cash cell", () => {
  it("is marked with the change it takes back, under the column's name and the line's words", async () => {
    const run = await cashRun([FIRST(), KIOSK()]);
    await run.write(1, RECEIPT, text("N/A"));
    const { id } = await run.last();
    run.grid.splice(1, 0, BAKERY());
    await run.undo(await run.plan());

    const undo = await run.last();
    // The second says that all of it is back.
    expect(undo.rows.map((r) => [r.kind, r.row, r.column, r.rowIs, r.oldValue, r.newValue, r.undoes])).toEqual([
      ["cell", 3, "Receipt", KIOSK_IS, "N/A", "", id],
      ["undo", null, "", "", "", "", id],
    ]);
    const again = await run.plan();
    expect(again.steps).toEqual([]);
    expect(again.kept.map((k) => k.reason.kind)).toEqual(["an undo", "already undone"]);
  });

  it("is marked on every row of a batch, with the line's words too", async () => {
    const run = await cashRun([FIRST(), KIOSK()]);
    const values = ["10.01.2027", "Demo Shop", "€5.00"].map((stringValue): sheets_v4.Schema$CellData => ({
      userEnteredValue: { stringValue },
    }));
    const fields = "userEnteredValue";
    await run.ports.takeBack("a-change-1", "The admin undid a change", () =>
      run.sheets.batchUpdate([
        { appendCells: { sheetId: run.sheetId, rows: [{ values }], fields } },
        {
          updateCells: {
            start: { sheetId: run.sheetId, rowIndex: 1, columnIndex: RECEIPT },
            rows: [{ values: [{ userEnteredValue: { stringValue: "N/A" } }] }],
            fields,
          },
        },
      ]),
    );
    const shop = "10.01.2027 · Demo Shop · €5.00";
    expect((await run.changeRows()).map((r) => [r.column, r.rowIs, r.undoes])).toEqual([
      ["Date", shop, "a-change-1"],
      ["Vendor", shop, "a-change-1"],
      ["Amount", shop, "a-change-1"],
      ["Receipt", KIOSK_IS, "a-change-1"],
    ]);
  });

  it("is marked on the row that says what landed differs too, with the line's words", async () => {
    const run = await cashRun([FIRST(), [...KIOSK().slice(0, RECEIPT), cell("N/A")]]);
    run.finance.onRead = (title, count, grid) => {
      if (title === run.name && count === 2) grid[1]![RECEIPT] = cell("n/a");
    };
    await run.ports.takeBack(
      "a-change-1",
      "The admin undid a change",
      () => run.sheets.writeCells(run.sheetId, [{ row: 1, col: RECEIPT, value: text("") }]),
      adminOverwrite([{ tab: run.name, row: 1, col: RECEIPT, seen: "N/A" }]),
    );
    expect((await run.changeRows()).map((r) => [r.why, r.rowIs, r.undoes])).toEqual([
      ["The admin undid a change", KIOSK_IS, "a-change-1"],
      [LANDED_DIFFERENTLY, KIOSK_IS, "a-change-1"],
    ]);
  });
});

describe("a line whose words another line had for a while", () => {
  it("is found again once an undo took the other line's words back", async () => {
    const run = await cashRun([KIOSK(), BAKERY()]);
    const ids: string[] = [];
    // The first line's receipt, then other words for it, and then the ones it had go to the other line.
    for (const [row, col, to] of [
      [0, RECEIPT, "N/A"],
      [0, AMOUNT, "€9.00"],
      [1, AMOUNT, "€8.00"],
    ] as const) {
      await run.write(row, col, text(to));
      ids.push((await run.last()).id);
    }
    const [receipt, reworded, took] = ids;
    expect(await undoOne(run, receipt!)).toEqual(["changed by a later change"]);

    // The undo of the last one logs those words as the ones it replaced, on the other line.
    for (const id of [took, reworded, receipt]) expect(await undoOne(run, id!)).toEqual([]);
    expect(filled(run.grid)).toEqual(filled([KIOSK(), BAKERY()]));
  });

  it("is kept when an undo of an older change is what gave the line other words", async () => {
    const run = await cashRun([BAKERY()]);
    await run.write(0, AMOUNT, text("€8.00"));
    const older = (await run.last()).id;
    await run.write(0, RECEIPT, text("N/A"));
    const { id } = await run.last();
    expect(await undoOne(run, older)).toEqual([]);
    // A person adds a line with the words the first one had, and the same receipt.
    run.grid.push([...KIOSK().slice(0, RECEIPT), cell("N/A")]);
    expect(await undoOne(run, id)).toEqual(["changed by a later change"]);
  });
});

describe("two cash lines one change wrote", () => {
  it("are each undone on their own line, though one took the other's old words", async () => {
    const run = await cashRun([KIOSK(), BAKERY()]);
    const before = filled(run.grid);
    await run.ports.under(
      "both",
      "A cash write",
      () =>
        run.sheets.writeCells(run.sheetId, [
          { row: 0, col: AMOUNT, value: text("€7.00") },
          { row: 1, col: AMOUNT, value: text("€8.00") },
        ]),
      adminOverwrite([
        { tab: run.name, row: 0, col: AMOUNT, seen: "€8.00" },
        { tab: run.name, row: 1, col: AMOUNT, seen: "€7.00" },
      ]),
    );
    run.grid.reverse();
    const plan = await run.plan();
    expect(plan.kept).toEqual([]);
    expect(plan.steps).toMatchObject([
      { row: 1, value: text("€8.00") },
      { row: 0, value: text("€7.00") },
    ]);
    await run.undo(plan);
    run.grid.reverse();
    expect(filled(run.grid)).toEqual(before);
  });
});

describe("cash changes and undos in any order", () => {
  /** Few values in the three words, so lines often share them, take them and give them back. */
  const TEXTS = [
    ["05.01.2027", "09.01.2027"],
    ["Demo Kiosk", "Demo Bakery", ""],
    ["€8.00", "€9.00", ""],
    ["", "Groceries"],
    ["CASH PAYMENT", ""],
    ["€72.00", "€8.00", ""],
    ["N/A", ""],
  ] as const;

  type Act = { write: { row: number; col: number; to: string } } | { undo: number };
  interface World {
    lines: CellInfo[][];
    acts: Act[];
  }
  const draw = (g: Gen): World => ({
    lines: g.array(1, 3, (h) => TEXTS.map((texts) => cell(h.pick(texts)))),
    acts: g.array(2, 9, (h): Act => {
      if (h.bool(0.4)) return { undo: h.int(0, 8) };
      const col = h.pick([0, 1, 1, 2, 2, 5, 6]);
      return { write: { row: h.int(0, 2), col, to: h.pick(TEXTS[col]!) } };
    }),
  });

  it(
    "each undo puts back the cell its change wrote and no other, and one with nothing since is never kept",
    { timeout: 30_000 },
    async () => {
      const seen = { undone: 0, kept: 0, again: 0 };
      await forAllAsync({ seed: 458, runs: 250 }, draw, async ({ lines, acts }) => {
        const run = await cashRun(structuredClone(lines));
        /** Each write: its line, which is its array in the fake, and what the cell showed before. */
        const made: { id: string; line: CellInfo[]; col: number; was: string; asItWas: boolean; at: number }[] = [];
        /** When each change was taken back, and by an undo of which. */
        const undos: { of: string; at: number }[] = [];
        const taken = (id: string) => undos.some((u) => u.of === id);

        const check = async (one: (typeof made)[number], at: number, change: LogChange) => {
          const plan = await run.plan([change]);
          for (const s of plan.steps) {
            expect(s).toMatchObject({
              kind: "cell",
              row: run.grid.indexOf(one.line),
              col: one.col,
              value: text(one.was),
            });
          }
          // Whatever came after it was taken back, and nothing older was: the tab is as this change left it.
          const since = made.filter((m) => m.at > one.at && !m.asItWas);
          const older = undos.some((u) => u.at > one.at && made.find((m) => m.id === u.of)!.at < one.at);
          const named = change.rows.every((r) => r.rowIs !== "");
          if (!taken(one.id) && named && !older && since.every((m) => taken(m.id))) {
            expect(plan.kept).toEqual([]);
            if (since.length > 0) seen.again++;
          }
          seen.kept += plan.kept.length;
          if (plan.steps.length === 0) return;
          const before = structuredClone(run.grid);
          await run.undo(plan);
          undos.push({ of: one.id, at });
          seen.undone++;
          before[run.grid.indexOf(one.line)]![one.col] = cell(one.was);
          expect(filled(run.grid)).toEqual(filled(before));
          const undo = await run.last();
          expect(undo.rows.map((r) => [r.kind, r.undoes])).toEqual([
            ["cell", one.id],
            ["undo", one.id],
          ]);
        };

        for (const [at, act] of acts.entries()) {
          if ("write" in act) {
            const { row, col, to } = act.write;
            const was = run.grid[row]?.[col]?.text ?? "";
            await run.write(row, col, text(to));
            made.push({ id: (await run.last()).id, line: run.grid[row]!, col, was, asItWas: was === to, at });
          } else if (made.length > 0) {
            const one = made[act.undo % made.length]!;
            await check(one, at, (await run.log()).changes.get(one.id)!);
          }
        }
        // Then what still stands, newest first, each by itself.
        for (const [i, one] of made.toReversed().entries()) {
          await check(one, acts.length + i, (await run.log()).changes.get(one.id)!);
        }
      });
      // Each happens, so no part of this is empty.
      expect(seen.undone).toBeGreaterThan(300);
      expect(seen.kept).toBeGreaterThan(150);
      expect(seen.again).toBeGreaterThan(90);
    },
  );
});
