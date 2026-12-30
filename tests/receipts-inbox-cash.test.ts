// What the app writes on a Cash tab (cash.ts) on the fakes, through the write path and the log, with undos the app's own code
// makes: a receipt on a line that is there or on a new one, the bank's withdrawals, what is refused, and what a write that
// fails half way leaves. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import type { CashLineOutcome } from "../src/shared/cash-book/plan-line";
import { stateOf } from "../src/shared/items/line";
import { changeWords } from "../src/shared/undo/words";
import { BY_HAND_SAYS } from "../src/tools/receipts-inbox/by-hand";
import { CASH_SAYS, type CashAsk, type CashChoice } from "../src/tools/receipts-inbox/cash";
import { readStored } from "../src/tools/receipts-inbox/stored-scan";
import { breaking, everything, itemLines, openItem, settle } from "./helpers/by-hand-world";
import {
  addLines,
  BANK,
  type CashWorld,
  cashWorld,
  fileCash,
  filedCash,
  gridOf,
  KIOSK,
  lineShown,
  madeAsk,
  receiptOf,
  scanAsk,
  shown,
  type Typed,
  typeLine,
  undoCash,
  withdrawal,
} from "./helpers/cash-world";
import { addScan, isInInbox, logOf } from "./helpers/file-step-world";
import { folderPaths } from "./helpers/scan-files";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const NO_ROW = 2;
const OCTOBER_FOLDER = "(10) October 2026 Receipts";
const KIOSK_NAME = "Example Kiosk_€8.40_12.10.2026.pdf";
const LATER: Typed = { kind: "payment", date: "14.10.2026", vendor: "Example Florist", amount: 1250 };
const ARTS: Typed = { ...KIOSK, vendor: "Example Arts", amount: 2000 };

const fileOf = (w: CashWorld, id: string) => w.drive.files.find((f) => f.id === id)!;
const placeOf = (w: CashWorld, id: string) => {
  const { name, folderId } = fileOf(w, id);
  return [w.drive.folders.find((f) => f.id === folderId)!.name, name];
};
const refusal = (status: number) => Object.assign(new Error("Not allowed"), { status });

/** The tab with these lines, and one scan of the kiosk's receipt with its open item. */
async function oneScan(lines: Typed[] = [BANK], next?: Typed[], over: Parameters<typeof addScan>[2] = {}) {
  const w = await cashWorld(lines, next);
  const scan = addScan(w, "Scan 0001", { vendor: "Kiosk", amount: "€8.40", date: "12.10.2026", ...over });
  openItem(w, NO_ROW, scan);
  await settle(w);
  return { w, scan };
}

const changesOf = async (w: CashWorld) => [...(await logOf(w)).changes.values()];

describe("a receipt on a new line", () => {
  it("goes after the last line with its balance, its chip and its file, and closes its item, all one Change", async () => {
    const { w, scan } = await oneScan();
    const change = await filedCash(w, scanAsk(scan, KIOSK, { category: "Groceries" }));

    expect(shown(w)).toEqual([lineShown(BANK, 10000), lineShown({ ...KIOSK, category: "Groceries" }, 9160, "receipt")]);
    const [date, , amount, , , balance, receipt] = gridOf(w)[1]!;
    expect([date!.numberValue, amount!.numberValue, balance!.formula]).toEqual([null, 8.4, true]);
    expect(receipt!.chipUris).toEqual([expect.stringContaining(scan)]);
    expect(placeOf(w, scan)).toEqual([OCTOBER_FOLDER, KIOSK_NAME]);
    expect(readStored(fileOf(w, scan).properties!).stored.reading).toMatchObject({
      read: { vendor: "Example Kiosk", amount: "€8.40", date: "12.10.2026", paidBy: "cash" },
      by: "admin",
    });
    expect(itemLines(w).map((l) => [stateOf(l), l.how, l.change])).toEqual([
      ["closed", "The admin filed it on the Cash tab", change],
    ]);

    const changes = await changesOf(w);
    expect(changes.map((c) => [c.id, c.why])).toEqual([[change, "The admin filed a cash receipt"]]);
    const cells = changes[0]!.rows.filter((r) => r.where === "Finance sheet");
    expect(cells.map((r) => [r.tab, r.column, r.newExact])).toEqual([
      ["Cash 2026", "Date", "text:12.10.2026"],
      ["Cash 2026", "Vendor", "text:Example Kiosk"],
      ["Cash 2026", "Amount", "number:8.4"],
      ["Cash 2026", "Category", "text:Groceries"],
      ["Cash 2026", "Details", "text:CASH PAYMENT"],
      ["Cash 2026", "Balance", "text:=F1-C2"],
      ["Cash 2026", "Receipt", `chip:${scan}`],
    ]);
    expect(new Set(cells.map((r) => r.rowIs))).toEqual(new Set(["12.10.2026 · Example Kiosk · €8.40"]));
  });

  it("says where it goes first, and gives a taken name a number", async () => {
    const { w, scan } = await oneScan();
    w.drive.putFile(w.drive.addPath(["2026 Demo Finances"]), "x.pdf", Buffer.from("x"));
    await filedCash(w, scanAsk(scan));
    const second = addScan(w, "Scan 0002", { vendor: "Kiosk", amount: "€8.40", date: "12.10.2026" });
    await settle(w);
    // The first is filed, so another of that day and amount is taken for its copy.
    const { plan, checked } = await fileCash(w, scanAsk(second));
    expect([plan, checked]).toMatchObject([
      { ok: true, outcome: { kind: "copy" } },
      { ok: false, changed: true },
    ]);
    // An unfiled line of its own is there: then it's a receipt like any other.
    await typeLine(w, KIOSK);
    const ask = scanAsk(second);
    const there = await fileCash(w, ask);
    expect(there.plan).toMatchObject({ goesTo: { folder: OCTOBER_FOLDER, name: KIOSK_NAME } });
    expect(there.filed).toMatchObject({ is: "done" });
    expect(placeOf(w, second)).toEqual([OCTOBER_FOLDER, KIOSK_NAME.replace(".pdf", "(2).pdf")]);
  });

  it("moves into the older of two folders of the month, under a name that is free in both, and so does a record", async () => {
    const { w, scan } = await oneScan();
    const [, path] = [...folderPaths(w)].find(([, p]) => p.at(-1) === OCTOBER_FOLDER)!;
    const older = w.drive.addPath(path);
    const { parentId } = w.drive.folders.find((f) => f.id === older)!;
    const newer = await w.drive.createFolder(parentId, OCTOBER_FOLDER);
    w.drive.putFile(newer, KIOSK_NAME, Buffer.from("another"));
    await filedCash(w, scanAsk(scan));
    await filedCash(w, madeAsk(LATER));
    const filed = w.drive.files.filter((f) => f.folderId === older).map((f) => f.name);
    expect(filed).toEqual([KIOSK_NAME.replace(".pdf", "(2).pdf"), expect.stringContaining("Example")]);
  });

  it("goes below a line whose amount can't be read, as long as that line has a balance", async () => {
    const unread: Typed = { ...LATER, amount: "12?", balance: "€87.50" };
    const { w, scan } = await oneScan([BANK, unread]);
    await filedCash(w, scanAsk(scan));
    expect(shown(w)[2]).toEqual(lineShown(KIOSK, 7910, "receipt"));

    for (const balance of ["", "?"]) {
      const { w, scan } = await oneScan([BANK, { ...unread, balance }]);
      const before = everything(w);
      expect((await fileCash(w, scanAsk(scan))).plan).toEqual({ ok: false, why: CASH_SAYS.noBalance });
      expect(everything(w)).toBe(before);
    }
  });

  it("takes the empty row an undo left, and counts from the line above it", async () => {
    const { w, scan } = await oneScan();
    await undoCash(w, await filedCash(w, madeAsk(LATER)));
    expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
    await filedCash(w, scanAsk(scan));
    expect(shown(w)).toEqual([lineShown(BANK, 10000), lineShown(KIOSK, 9160, "receipt")]);
  });

  it("counts from cash carried over, also while its amount is empty", async () => {
    const carried: Typed = { ...BANK, vendor: "", amount: "", category: "", details: "CASH CARRIED OVER from 2025" };
    const { w, scan } = await oneScan([carried]);
    expect(gridOf(w)[0]![5]).toMatchObject({ text: "", formula: true });
    await filedCash(w, scanAsk(scan));
    expect(shown(w)[1]![5]).toBe("-€8.40");
  });

  it("isn't the first line of a tab", async () => {
    const { w, scan } = await oneScan([]);
    expect((await fileCash(w, scanAsk(scan))).plan).toEqual({ ok: false, why: CASH_SAYS.paymentFirst });
  });

  it("is refused when somebody adds a line at the end after the check, with nothing written", async () => {
    const { w, scan } = await oneScan();
    const between = () => typeLine(w, LATER);
    const { checked, filed } = await fileCash(w, scanAsk(scan), { between });
    expect([checked!.ok, filed]).toMatchObject([true, { is: "refused", why: CASH_SAYS.changed, plan: { ok: true } }]);
    expect(shown(w)).toEqual([lineShown(BANK, 10000), lineShown(LATER, 8750)]);
    expect([isInInbox(w, scan), await changesOf(w)]).toEqual([true, []]);
  });

  it("is refused by the write path when the line comes in the last moment, whole", async () => {
    for (const [row, col] of [
      [1, 0],
      [0, 2],
    ] as const) {
      const { w, scan } = await oneScan();
      // The month's folder is there, so nothing at all is written before the line.
      for (const [, path] of folderPaths(w)) w.drive.addPath(path);
      const batch = w.sheets.onRead;
      let reads = 0;
      const { filed } = await fileCash(w, scanAsk(scan), {
        between: () => {
          w.sheets.onRead = (title, count, grid) => {
            batch?.(title, count, grid);
            // The write's own look reads once, and the write path right after it.
            if (title !== "Cash" || ++reads !== 2) return;
            grid[row] ??= Array.from({ length: 7 }, () => cell(""));
            grid[row]![col] = cell("€1.00");
          };
        },
      });
      expect(filed).toMatchObject({ is: "refused", why: CASH_SAYS.changed });
      expect([gridOf(w)[1]?.[1]?.text ?? "", isInInbox(w, scan), await changesOf(w)]).toEqual(["", true, []]);
    }
  });
});

/** Chooses by its place. */
const chosen =
  (at: number) =>
  ({ outcome }: { outcome: CashLineOutcome }): CashChoice => {
    if (outcome.kind !== "choose") throw new Error(outcome.kind);
    return outcome.choices[at]!.files;
  };

describe("a receipt on a line that is there", () => {
  it("writes the receipt column only, whatever the line's vendor and place", async () => {
    const line: Typed = { ...KIOSK, vendor: "The kiosk", date: "10.10.2026" };
    const { w, scan } = await oneScan([BANK, line, LATER]);
    const change = await filedCash(w, scanAsk(scan, KIOSK, { category: "Groceries" }), { choose: chosen(0) });
    expect(shown(w)).toEqual([lineShown(BANK, 10000), lineShown(line, 9160, "receipt"), lineShown(LATER, 7910)]);
    const [filed] = await changesOf(w);
    const rows = filed!.rows.filter((r) => r.where === "Finance sheet");
    expect(rows.map((r) => [r.column, r.rowIs])).toEqual([["Receipt", "10.10.2026 · The kiosk · €8.40"]]);
    // It rests on nothing, so it can be undone under later lines.
    expect(await undoCash(w, change)).toBeNull();
    expect(shown(w)[1]).toEqual(lineShown(line, 9160));
    expect(placeOf(w, scan)).toEqual(["Receipts inbox", KIOSK_NAME]);
  });

  it("goes on the line chosen of two, or on a new one, and on none that the plan doesn't give", async () => {
    const lines = [BANK, KIOSK, { ...KIOSK, vendor: "Example Arts" }];
    for (const [at, row] of [
      [0, 1],
      [1, 2],
      [2, 3],
    ] as const) {
      const { w, scan } = await oneScan(lines);
      const choose = ({ outcome }: { outcome: CashLineOutcome }) => {
        if (outcome.kind !== "choose") throw new Error(outcome.kind);
        return outcome.choices[at]!.files;
      };
      await filedCash(w, scanAsk(scan), { choose });
      expect(shown(w).map((l) => l[6])).toEqual(
        Array.from({ length: Math.max(3, row + 1) }, (_, i) => (i === row ? "receipt" : "")),
      );
    }
    const { w, scan } = await oneScan(lines);
    const before = everything(w);
    const { checked } = await fileCash(w, scanAsk(scan));
    expect(checked).toMatchObject({ ok: false, changed: true, plan: { outcome: { kind: "choose" } } });
    expect(everything(w)).toBe(before);
  });

  it("isn't confirmed any more once the plan is another", async () => {
    const { w, scan } = await oneScan([BANK, KIOSK]);
    const { checked } = await fileCash(w, scanAsk(scan), {
      before: () => (gridOf(w)[1]![6] = cell("Paper receipt")),
    });
    expect(checked).toMatchObject({ ok: false, changed: true, plan: { ok: true, outcome: { kind: "copy" } } });

    // The line that was confirmed is still offered, but beside another one: the admin chooses again.
    const two = await oneScan([BANK, KIOSK]);
    const beside = await fileCash(two.w, scanAsk(two.scan), {
      before: () => typeLine(two.w, { ...KIOSK, vendor: "Example Arts" }),
    });
    expect(beside.checked).toMatchObject({ ok: false, changed: true, plan: { outcome: { kind: "choose" } } });
  });
});

describe("undo", () => {
  it("clears the line and leaves its row, sends the scan back to the inbox, and opens its item", async () => {
    const { w, scan } = await oneScan();
    const change = await filedCash(w, scanAsk(scan, KIOSK, { category: "Groceries" }));
    expect(await undoCash(w, change)).toBeNull();
    expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
    expect(gridOf(w)).toHaveLength(2);
    expect(placeOf(w, scan)).toEqual(["Receipts inbox", KIOSK_NAME]);
    expect(readStored(fileOf(w, scan).properties!).stored.reading!.read).toMatchObject({ paidBy: "card" });
    expect(itemLines(w).map(stateOf)).toEqual(["open"]);
  });

  it("takes the last line only, says which one to undo first, and then goes from the bottom up", async () => {
    const { w, scan } = await oneScan();
    const first = await filedCash(w, scanAsk(scan));
    const second = await filedCash(w, madeAsk(ARTS));
    const third = await filedCash(w, madeAsk(LATER));
    const before = everything(w);
    const why = (line: string) =>
      `Later lines of the Cash 2026 tab count from this one: Undo the last one first, ${line}, or ask support to clear it`;
    for (const change of [first, second])
      expect(await undoCash(w, change)).toBe(why("Example Florist, 14.10.2026, €12.50"));
    expect(everything(w)).toBe(before);

    for (const change of [third, second, first]) expect(await undoCash(w, change)).toBeNull();
    expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
  });

  it("names a line that somebody typed below, or says that there is something", async () => {
    const { w, scan } = await oneScan();
    const change = await filedCash(w, scanAsk(scan));
    await typeLine(w, LATER);
    expect(await undoCash(w, change)).toContain("Example Florist, 14.10.2026, €12.50");
    gridOf(w)[2] = [cell(""), cell(""), cell(""), cell(""), cell("Ask the bank")];
    expect(await undoCash(w, change)).toBe(
      "Something stands below this line of the Cash 2026 tab, and later lines count from this one: Ask support to clear it",
    );
  });

  it("keeps the line when a line comes below it just before the undo writes", async () => {
    const { w, scan } = await oneScan();
    const change = await filedCash(w, scanAsk(scan));
    expect(await undoCash(w, change, () => typeLine(w, LATER))).toBe("changed just before the undo");
    expect(shown(w)).toHaveLength(3);
  });

  it("keeps the line when its balance is empty now, or when somebody wrote more on it", async () => {
    const emptied = await oneScan();
    const change = await filedCash(emptied.w, scanAsk(emptied.scan));
    gridOf(emptied.w)[1]![5] = cell("");
    expect(await undoCash(emptied.w, change)).toBe("Changed by hand in the sheet since the run");

    const { w, scan } = await oneScan();
    const other = await filedCash(w, scanAsk(scan));
    gridOf(w)[1]![3] = cell("Groceries");
    expect(await undoCash(w, other)).toBe("Changed since the run, by hand or by another change");
    expect(shown(w)[1]![6]).toBe("receipt");
  });

  it("doesn't mind a balance that shows something else by now: it follows from the lines above", async () => {
    const { w, scan } = await oneScan();
    const change = await filedCash(w, scanAsk(scan));
    gridOf(w)[0]![2] = cell("€200.00", 200);
    expect(await undoCash(w, change)).toBeNull();
    expect(shown(w)).toHaveLength(1);
  });
});

describe("undo of lines that share their date, vendor and amount", () => {
  const FEE: Typed = { kind: "fee", date: "20.10.2026", vendor: "Example Bank", amount: 444, receipt: "N/A" };

  it("takes two equal withdrawals of one day back, and two equal card fees", async () => {
    for (const [amounts, fees] of [
      [[5000, 5000], {}],
      [[10000, 5000], { 10000: 444, 5000: 444 }],
    ] as [number[], Record<number, number>][]) {
      const w = await cashWorld([BANK]);
      const added = await addLines(
        w,
        amounts.map((amount) => withdrawal("20.10.2026", amount)),
        { fees },
      );
      if (added.is !== "done") throw new Error(JSON.stringify(added));
      expect(await undoCash(w, added.change!)).toBeNull();
      expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
    }
  });

  it("goes from the bottom up, each by its own row, and a line that moved is kept", async () => {
    const w = await cashWorld([BANK, { ...FEE, amount: 5000 }]);
    // Each its own payment: the second has a line of its own, since the first has a receipt by then.
    await typeLine(w, KIOSK);
    const first = await filedCash(w, madeAsk());
    await typeLine(w, KIOSK);
    const ask = madeAsk(KIOSK, {
      document: { is: "made", pdf: Buffer.from("Another record"), record: "cash-payment" },
    });
    const second = await filedCash(w, ask);
    expect(shown(w).map((l) => l[6])).toEqual(["", "N/A", "receipt", "receipt"]);
    // Neither added a line, so either can go first, and takes its own receipt.
    expect(await undoCash(w, first)).toBeNull();
    expect(shown(w).map((l) => l[6])).toEqual(["", "N/A", "", "receipt"]);
    // With a row removed above, the number leads to nothing of its own.
    gridOf(w).splice(1, 1);
    expect(await undoCash(w, second)).toBe(
      "Can't tell which row this was: Its date, vendor and amount don't name just one",
    );
    expect(shown(w).map((l) => l[6])).toEqual(["", "", "receipt"]);
  });

  it("takes a receipt off the one of two equal lines it was put on, or a new line beside them", async () => {
    for (const at of [0, 1, 2]) {
      const { w, scan } = await oneScan([BANK, KIOSK, KIOSK]);
      const before = shown(w);
      const choose = ({ outcome }: { outcome: CashLineOutcome }) => {
        if (outcome.kind !== "choose") throw new Error(outcome.kind);
        return outcome.choices[at]!.files;
      };
      const change = await filedCash(w, scanAsk(scan), { choose });
      expect(await undoCash(w, change)).toBeNull();
      expect([shown(w), isInInbox(w, scan)]).toEqual([before, true]);
    }
  });

  it("names the equal line below as the one to undo first", async () => {
    const w = await cashWorld([BANK]);
    const first = await addLines(w, [withdrawal("20.10.2026", 5000)]);
    const second = await addLines(w, [withdrawal("20.10.2026", 5000), withdrawal("20.10.2026", 5000)]);
    if (first.is !== "done" || second.is !== "done") throw new Error("Not added");
    expect(await undoCash(w, first.change!)).toContain("Undo the last one first, Example Bank, 20.10.2026");
    expect(await undoCash(w, second.change!)).toBeNull();
    expect(await undoCash(w, first.change!)).toBeNull();
    expect(shown(w)).toHaveLength(1);
  });
});

describe("an undo that breaks off", () => {
  const OPENING: Typed = { ...BANK, date: "01.01.2027", category: "", details: "CASH CARRIED OVER", amount: 3000 };
  const equal = [KIOSK, KIOSK];

  /** Something filed or added, its Change, and what is there when all of it is back. */
  const CASES: [string, () => Promise<{ w: CashWorld; change: string; isBack: () => boolean }>][] = [
    [
      "a scan on a new line",
      async () => {
        const { w, scan } = await oneScan();
        return { w, change: await filedCash(w, scanAsk(scan)), isBack: () => isInInbox(w, scan) };
      },
    ],
    [
      "a scan on one of two equal lines",
      async () => {
        const { w, scan } = await oneScan([BANK, ...equal]);
        const choose = ({ outcome }: { outcome: CashLineOutcome }) =>
          outcome.kind === "choose" ? outcome.choices[0]!.files : (outcome as CashChoice);
        return { w, change: await filedCash(w, scanAsk(scan), { choose }), isBack: () => isInInbox(w, scan) };
      },
    ],
    [
      "a record on a new line",
      async () => {
        const w = await cashWorld([BANK]);
        const change = await filedCash(w, madeAsk());
        const { id } = w.drive.files.find((f) => f.name === KIOSK_NAME)!;
        return { w, change, isBack: () => placeOf(w, id)[0] === "Duplicates" };
      },
    ],
    [
      "withdrawals over two years",
      async () => {
        const w = await cashWorld([BANK], [OPENING]);
        const added = await addLines(w, [withdrawal("30.12.2026", 7000), withdrawal("05.01.2027", 6000)]);
        if (added.is !== "done") throw new Error(JSON.stringify(added));
        return { w, change: added.change!, isBack: () => shown(w, 2027).length === 1 };
      },
    ],
  ];

  it.each(
    CASES.flatMap(([what, make]) =>
      (["before it lands", "after it lands"] as const).map((when) => [what, when, make] as const),
    ),
  )("%s, at any one call %s, is finished by the next", { timeout: 60_000 }, async (what, when, make) => {
    const lines = what.includes("equal") ? 3 : 1;
    for (let n = 1; ; n++) {
      const { w, change, isBack } = await make();
      const { ports, count } = breaking(w, n, when);
      await undoCash(w, change, undefined, ports).catch(() => "it broke off");
      if (count.calls < n) break;
      const at = `call ${n}: ${count.order[n - 1]}`;
      const before = shown(w);
      const why = await undoCash(w, change);
      // The log has the clearing and never heard that it was made, and a person may have typed the lines again since.
      if (why?.startsWith("An undo stopped before it knew")) {
        expect([what, when, count.order[n - 1]]).toEqual([CASES[3]![0], "after it lands", "log.batchUpdate"]);
        expect(shown(w), at).toEqual(before);
        continue;
      }
      if (why !== null) expect(why, at).toMatch(/^Already undone/);
      expect([shown(w).length, shown(w).every((l) => l[6] === ""), isBack()], at).toEqual([lines, true, true]);
    }
  });

  it("leaves the same line that a person typed again since, and says that it was changed by hand", async () => {
    for (const isMade of [false, true]) {
      const { w, scan } = await oneScan();
      const change = await filedCash(w, isMade ? madeAsk() : scanAsk(scan));
      // The line is cleared, and Google fails before the undo logs a second write: no later row says that this one landed.
      const write = w.sheets.writeCells.bind(w.sheets);
      w.sheets.writeCells = async (sheetId, writes) => {
        await write(sheetId, writes);
        throw new Error("The answer was lost");
      };
      await expect(undoCash(w, change)).rejects.toThrow("The answer was lost");
      w.sheets.writeCells = write;
      const { undoneBy } = (await logOf(w)).changes.get(change)!;
      expect([shown(w).length, new Set(undoneBy.map((r) => r.tab))]).toEqual([1, new Set(["Cash 2026"])]);

      await typeLine(w, KIOSK);
      const typed = shown(w);
      expect(await undoCash(w, change)).toBe("Changed by hand in the sheet since the run");
      expect(shown(w)).toEqual(typed);
      expect(typed).toEqual([lineShown(BANK, 10000), lineShown(KIOSK, 9160)]);
    }
  });

  it("is finished though another line has taken its row since", async () => {
    const { w, scan } = await oneScan();
    const change = await filedCash(w, scanAsk(scan));
    const move = w.drive.moveFile.bind(w.drive);
    w.drive.moveFile = () => Promise.reject(new Error("Google is down"));
    await expect(undoCash(w, change)).rejects.toThrow("Google is down");
    w.drive.moveFile = move;
    expect([shown(w).length, isInInbox(w, scan)]).toEqual([1, false]);
    await typeLine(w, { ...KIOSK, vendor: "Example Arts" });
    expect(await undoCash(w, change)).toBeNull();
    expect([shown(w)[1]![1], isInInbox(w, scan)]).toEqual(["Example Arts", true]);
  });
});

describe("a record the program made", () => {
  it("is uploaded to the month's folder with what it is and what it reads, and undo moves it to Duplicates", async () => {
    const w = await cashWorld([BANK]);
    const change = await filedCash(w, madeAsk());
    const [record] = w.drive.files.filter((f) => f.name === KIOSK_NAME);
    expect(placeOf(w, record!.id)).toEqual([OCTOBER_FOLDER, KIOSK_NAME]);
    expect(readStored(record!.properties!).stored).toMatchObject({
      is: "scan",
      decisions: { record: "cash-payment" },
      reading: { read: { vendor: "Example Kiosk", paidBy: "cash" }, by: "admin" },
    });
    expect(shown(w)[1]).toEqual(lineShown(KIOSK, 9160, "receipt"));
    expect((await changesOf(w)).map((c) => [c.why, changeWords(c, w.program)])).toEqual([
      ["The admin made and filed a record of a cash payment", "Added Example Kiosk, 12.10.2026, €8.40 to the Cash tab"],
    ]);

    expect(await undoCash(w, change)).toBeNull();
    expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
    expect(placeOf(w, record!.id)).toEqual(["Duplicates", KIOSK_NAME]);
  });
});

describe("what goes wrong", () => {
  /** Google says no to the chip, and to the link that would take its place. */
  const noReceipt = (w: CashWorld, status: number) => {
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = (sheetId, writes) =>
      writes.some((c) => c.value.kind === "fileChip" || c.value.kind === "hyperlink")
        ? Promise.reject(refusal(status))
        : write(sheetId, writes);
    return () => (w.sheets.writeCells = write);
  };

  it.each([400, 500])(
    "a chip that fails after the line is in (%i): it says so, and undo clears the line",
    async (status) => {
      for (const isMade of [false, true]) {
        const { w, scan } = await oneScan();
        const before = everything(w);
        const allow = noReceipt(w, status);
        const { filed } = await fileCash(w, isMade ? madeAsk() : scanAsk(scan));
        allow();
        expect(filed).toMatchObject({
          is: "part",
          done: [
            ...(isMade ? [`The record is in the folder "${OCTOBER_FOLDER}".`] : []),
            "The line is on the Cash tab.",
          ],
          left: [
            "The receipt isn't on that line.",
            ...(isMade ? [] : ["Its file is still in the receipts inbox."]),
            "Undo this, which clears the line, and then file it again.",
          ],
        });
        expect(shown(w)[1]).toEqual(lineShown(KIOSK, 9160));
        expect(await undoCash(w, (filed as { change: string }).change)).toBeNull();
        expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
        if (isMade)
          expect(w.drive.files.filter((f) => f.name === KIOSK_NAME).map((f) => placeOf(w, f.id)[0])).toEqual([
            "Duplicates",
          ]);
        else expect(everything(w).includes(KIOSK_NAME)).toBe(before.includes(KIOSK_NAME));
        // And it can be filed again.
        await filedCash(w, scanAsk(scan));
      }
    },
  );

  it("a record whose chip failed stays with its line once a person corrected the line's vendor and amount", async () => {
    const w = await cashWorld([BANK]);
    const allow = noReceipt(w, 500);
    const { filed } = await fileCash(w, madeAsk());
    allow();
    gridOf(w)[1]![1] = cell("Example Arts");
    gridOf(w)[1]![2] = cell("€9.40", 9.4);
    // The sheet works out the balance of the corrected amount, as a real one does at once and the fake does on a read.
    await w.sheets.readCells("Cash");
    const before = everything(w);
    expect(await undoCash(w, (filed as { change: string }).change)).toBe("Can't find the row: It moved or was removed");
    expect(everything(w)).toBe(before);
  });

  it("a record whose line failed: it says to undo first, and undo moves the record to Duplicates", async () => {
    const w = await cashWorld([BANK]);
    w.sheets.throwOnBatch = refusal(500);
    const { filed } = await fileCash(w, madeAsk());
    w.sheets.throwOnBatch = null;
    expect(filed).toMatchObject({
      is: "part",
      left: [
        "The line isn't on the Cash tab.",
        "Undo moves the record to Duplicates.",
        "Undo this first, and then file it again.",
      ],
    });
    expect(await undoCash(w, (filed as { change: string }).change)).toBeNull();
    const { id } = w.drive.files.find((f) => f.name === KIOSK_NAME)!;
    expect([shown(w).length, placeOf(w, id)[0]]).toEqual([1, "Duplicates"]);
  });

  it("a tab with no row left: refused before the record is uploaded or anything is logged", async () => {
    const w = await cashWorld([BANK]);
    w.sheets.tab("Cash").rowCount = 1;
    const before = everything(w);
    expect((await fileCash(w, madeAsk())).plan).toEqual({ ok: false, why: CASH_SAYS.noRoom });
    expect(await addLines(w, [withdrawal("20.10.2026", 5550)])).toEqual({ is: "not checked", why: CASH_SAYS.noRoom });
    expect([everything(w), await changesOf(w)]).toEqual([before, []]);
    // On a line that is there, no row is needed.
    w.sheets.tab("Cash").rowCount = 2;
    await typeLine(w, KIOSK);
    expect((await fileCash(w, madeAsk())).filed).toMatchObject({ is: "done" });
  });

  it("a chip that Sheets refuses or drops becomes a link, as in the month tabs, and undo takes it back", async () => {
    for (const how of ["refused", "dropped"]) {
      const { w, scan } = await oneScan();
      const write = w.sheets.writeCells.bind(w.sheets);
      if (how === "dropped") w.sheets.dropsChips = true;
      else
        w.sheets.writeCells = (sheetId, writes) =>
          writes.some((c) => c.value.kind === "fileChip") ? Promise.reject(refusal(400)) : write(sheetId, writes);
      const change = await filedCash(w, scanAsk(scan));
      expect(gridOf(w)[1]![6]!.links).toEqual([expect.stringContaining(scan)]);
      expect(await undoCash(w, change)).toBeNull();
      expect(shown(w)).toHaveLength(1);
    }
  });

  it("a scan that can't be moved: it says so, and undo clears its line, or takes it off one that was there", async () => {
    for (const [lines, what] of [
      [[BANK], "clears the line"],
      [[BANK, KIOSK], "takes the receipt off the line"],
    ] as [Typed[], string][]) {
      const { w, scan } = await oneScan(lines);
      const before = shown(w);
      const move = w.drive.moveFile.bind(w.drive);
      w.drive.moveFile = () => Promise.reject(refusal(500));
      const { filed } = await fileCash(w, scanAsk(scan));
      w.drive.moveFile = move;
      expect(filed).toMatchObject({
        is: "part",
        left: [
          "It isn't known whether its file is out of the receipts inbox.",
          `Undo this, which ${what}, and then file it again.`,
        ],
      });
      expect((await fileCash(w, scanAsk(scan))).plan).toEqual({ ok: false, why: BY_HAND_SAYS.onCashLine });
      expect(await undoCash(w, (filed as { change: string }).change)).toBeNull();
      expect([shown(w), isInInbox(w, scan)]).toEqual([before, true]);
    }
  });

  it.each(["before it lands", "after it lands"] as const)(
    "any one call to Google that fails %s leaves nothing, or a Change that undo takes back whole",
    { timeout: 60_000 },
    async (when) => {
      const seen = new Set<string>();
      for (const [name, make] of [
        ["scan", (scan: string) => scanAsk(scan)],
        ["made", () => madeAsk()],
      ] as [string, (scan: string) => CashAsk][]) {
        for (let n = 1; ; n++) {
          const { w, scan } = await oneScan();
          const before = shown(w);
          const { ports, count } = breaking(w, n, when);
          const result = await fileCash(w, make(scan), { ports }).catch((err: unknown) => ({ threw: err }));
          if (count.calls < n) break;
          const at = `${name}, call ${n}: ${count.order[n - 1]}`;
          if ("threw" in result || result.filed === null || result.filed.is === "refused") {
            expect([shown(w), isInInbox(w, scan)], at).toEqual([before, true]);
            seen.add("nothing");
            continue;
          }
          const { filed } = result;
          if (filed.is === "locked") throw new Error(at);
          seen.add(filed.is);
          const isLineIn = shown(w).length > before.length;
          // Every sentence that says a thing is in is right.
          if (filed.is === "part" && filed.done.includes("The line is on the Cash tab."))
            expect(isLineIn, at).toBe(true);
          if (filed.is === "part" && filed.left.includes("The line isn't on the Cash tab."))
            expect(isLineIn, at).toBe(false);
          if (!isLineIn) continue;
          expect(shown(w)[1]!.slice(0, 6), at).toEqual(lineShown(KIOSK, 9160).slice(0, 6));
          // When the log itself failed, the Change can't always be named; it is in the log all the same.
          const changes = await changesOf(w);
          expect(changes, at).toHaveLength(1);
          expect(await undoCash(w, changes[0]!.id), at).toBeNull();
          expect([shown(w), isInInbox(w, scan)], at).toEqual([before, true]);
        }
      }
      expect([...seen].sort()).toEqual(["done", "nothing", "part"]);
    },
  );

  it("a month with no folder gets one under the run lock, and nothing while a run holds it", async () => {
    const { w, scan } = await oneScan();
    w.isLocked = true;
    const before = everything(w);
    expect((await fileCash(w, scanAsk(scan))).filed).toEqual({ is: "locked", why: "A run is going" });
    expect(everything(w)).toBe(before);
  });
});

describe("what is refused in words, with nothing written", () => {
  it.each<[string, (w: CashWorld, scan: string) => unknown, Partial<CashAsk>, string]>([
    ["no vendor", () => {}, { receipt: { ...receiptOf(), vendor: " " } }, "Type the vendor's name."],
    [
      "a date after today",
      () => {},
      { receipt: receiptOf({ ...KIOSK, date: "20.11.2026" }) },
      "The date can't be after today.",
    ],
    ["the withdrawals' Category", () => {}, { category: "cash withdraw" }, CASH_SAYS.withdrawalCategory],
    [
      "a year with no open sheet",
      () => {},
      { receipt: receiptOf({ ...KIOSK, date: "12.10.2025" }) },
      "No finance sheet is open for 2025, so nothing dated in 2025 can go on a Cash tab.",
    ],
    [
      "a sheet with no Cash tab",
      (w) => (w.sheets.tabs = w.sheets.tabs.filter((t) => t.title !== "Cash")),
      {},
      "The finance sheet for 2026 has no Cash tab. Tell support.",
    ],
    [
      "columns that moved",
      (w) => (gridOf(w)[0]![1] = cell("01.10.2026")),
      {},
      "Ask support to look for a column that was added or removed, or to correct that cell.",
    ],
    [
      "a scan that is gone",
      (w) => (w.drive.files = w.drive.files.filter((f) => f.name !== "Scan 0001.pdf")),
      {},
      CASH_SAYS.notInInbox,
    ],
    ["a scan set aside", (w, scan) => stamp(w, scan, { "scan.discarded": "Private" }), {}, BY_HAND_SAYS.setAside],
    ["a form", (w, scan) => stamp(w, scan, { "scan.record": "missing-receipt-form" }), {}, CASH_SAYS.aForm],
    ["a receipt of two pages", (w, scan) => stamp(w, scan, { "scan.pages": "2" }), {}, CASH_SAYS.severalPages],
  ])("%s", async (_, spoil, over, why) => {
    const { w, scan } = await oneScan();
    spoil(w, scan);
    const before = everything(w);
    const { plan } = await fileCash(w, scanAsk(scan, KIOSK, over));
    expect(plan).toMatchObject({ ok: false, why: expect.stringContaining(why) });
    expect(everything(w)).toBe(before);
  });

  const stamp = (w: CashWorld, id: string, values: Record<string, string>) => {
    const file = fileOf(w, id);
    file.properties = { ...file.properties, "scan.v": "1", ...values };
  };

  it("a scan that somebody decided about since the check, and one whose content is in the month's folder", async () => {
    const { w, scan } = await oneScan();
    const { filed } = await fileCash(w, scanAsk(scan), {
      between: () => stamp(w, scan, { "scan.discarded": "Private" }),
    });
    expect(filed).toMatchObject({ is: "refused", plan: { ok: false, why: BY_HAND_SAYS.setAside } });
    expect(shown(w)).toHaveLength(1);

    // Nothing points at it there, or the line that does would be named before the click (receipts-inbox-cash-once.test.ts).
    const twice = await oneScan();
    const [, path] = [...folderPaths(twice.w)].find(([, p]) => p.at(-1) === OCTOBER_FOLDER)!;
    twice.w.drive.putFile(twice.w.drive.addPath(path), "By hand.pdf", Buffer.from("Scan 0001"));
    const ask = scanAsk(twice.scan);
    expect((await fileCash(twice.w, ask)).filed).toMatchObject({ is: "refused", why: BY_HAND_SAYS.sameContent });
    expect(shown(twice.w)).toHaveLength(1);
  });
});

describe("the bank's withdrawals", () => {
  const FEE: Typed = { kind: "fee", date: "20.10.2026", vendor: "Example Bank", amount: 444, receipt: "N/A" };
  const TAKEN: Typed = { ...BANK, date: "20.10.2026", amount: 5550, receipt: "N/A" };

  it("get a line each, and one for a card fee, in one Change; a second time adds none", async () => {
    const w = await cashWorld([BANK]);
    const bank = [withdrawal("01.10.2026", 10000), withdrawal("20.10.2026", 5550)];
    const added = await addLines(w, bank, { fees: { 5550: 444 } });
    expect(shown(w)).toEqual([lineShown(BANK, 10000), lineShown(TAKEN, 15550), lineShown(FEE, 15106)]);
    const [change] = await changesOf(w);
    expect(added).toEqual({ is: "done", change: change!.id, added: 2 });
    expect(change!.why).toBe("Cash withdrawals from the bank");
    expect(changeWords(change!, w.program)).toBe("Added lines to the Cash tab");
    expect(new Set(change!.rows.map((r) => r.rowIs))).toEqual(
      new Set(["20.10.2026 · Example Bank · €55.50", "20.10.2026 · Example Bank · €4.44"]),
    );

    expect(await addLines(w, bank, { fees: { 5550: 444 } })).toEqual({ is: "done", change: null, added: 0 });
    expect(await undoCash(w, change!.id)).toBeNull();
    expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
  });

  it("can start a tab, whose first balance is the amount itself", async () => {
    const w = await cashWorld([]);
    await addLines(w, [withdrawal("20.10.2026", 5550)], { fees: { 5550: 444 } });
    expect(shown(w)).toEqual([lineShown(TAKEN, 5550), lineShown(FEE, 5106)]);
    expect((await changesOf(w))[0]!.rows.flatMap((r) => (r.column === "Balance" ? [r.newExact] : []))).toEqual([
      "text:=C1",
      "text:=F1-C2",
    ]);
  });

  it("aren't undone once a later line counts from them", async () => {
    const { w, scan } = await oneScan([BANK]);
    await addLines(w, [withdrawal("20.10.2026", 5550)]);
    const [change] = await changesOf(w);
    await filedCash(w, scanAsk(scan));
    expect(await undoCash(w, change!.id)).toContain("Example Kiosk, 12.10.2026, €8.40");
  });

  it("are left alone when the tab changed since the check, or an amount of that week can't be read", async () => {
    const w = await cashWorld([BANK]);
    const added = await addLines(w, [withdrawal("20.10.2026", 5550)], { between: () => typeLine(w, LATER) });
    expect(added).toMatchObject({ is: "refused" });
    expect([shown(w).length, await changesOf(w)]).toEqual([2, []]);

    const unread = await cashWorld([BANK, { ...TAKEN, amount: "55,5O", balance: "€155.50" }]);
    // Typed with the day the cash was taken out, it may be the one the bank booked a week later.
    for (const date of ["20.10.2026", "27.10.2026"])
      expect(await addLines(unread, [withdrawal(date, 5550)])).toEqual({
        is: "not checked",
        why: "The amount of a line of 20.10.2026 on the Cash 2026 tab can't be read. Ask support to correct it.",
      });
    expect(await addLines(unread, [withdrawal("28.10.2026", 5550)])).toMatchObject({ is: "done", added: 1 });
  });

  it("throws when Google says no before anything is logged, and says so when it does after", async () => {
    const w = await cashWorld([BANK]);
    w.sheets.throwOnBatch = refusal(403);
    const added = await addLines(w, [withdrawal("20.10.2026", 5550)]);
    expect(added).toMatchObject({
      is: "part",
      added: 0,
      left: ["1 line for cash withdrawals couldn't be added to the Cash tab."],
    });
    expect(shown(w)).toHaveLength(1);
  });
});

describe("with two years open", () => {
  const NEW_YEAR: Typed = { ...KIOSK, date: "04.01.2027" };
  const OPENING: Typed = { ...BANK, date: "01.01.2027", category: "", details: "CASH CARRIED OVER", amount: 3000 };

  it("a payment goes on the tab and in the folder of its own year, and undo takes it back there", async () => {
    for (const [line, year, rows] of [
      [NEW_YEAR, 2027, [1, 2]],
      [{ ...KIOSK, date: "30.12.2026" }, 2026, [2, 1]],
    ] as const) {
      const { w, scan } = await oneScan([BANK], [OPENING]);
      const change = await filedCash(w, scanAsk(scan, line));
      expect([shown(w).length, shown(w, 2027).length]).toEqual(rows);
      expect(placeOf(w, scan)[0]).toBe(year === 2027 ? "(1) January 2027 Receipts" : "(12) December 2026 Receipts");
      expect((await changesOf(w))[0]!.rows.filter((r) => r.where === "Finance sheet")[0]!.tab).toBe(`Cash ${year}`);
      expect(await undoCash(w, change)).toBeNull();
      expect([shown(w).length, shown(w, 2027).length, isInInbox(w, scan)]).toEqual([1, 1, true]);
    }
  });

  it("the bank's withdrawals go each on its own year's tab, one Change that undo takes back whole", async () => {
    const w = await cashWorld([BANK], [OPENING]);
    const bank = [withdrawal("05.01.2027", 6000), withdrawal("30.12.2026", 7000)];
    expect(await addLines(w, bank)).toMatchObject({ is: "done", added: 2 });
    expect([shown(w).at(-1)!.slice(0, 6), shown(w, 2027).at(-1)!.slice(0, 6)]).toEqual([
      lineShown({ ...BANK, date: "30.12.2026", amount: 7000 }, 17000).slice(0, 6),
      lineShown({ ...BANK, date: "05.01.2027", amount: 6000 }, 9000).slice(0, 6),
    ]);
    const changes = await changesOf(w);
    expect(changes).toHaveLength(1);
    expect(await undoCash(w, changes[0]!.id)).toBeNull();
    expect([shown(w).length, shown(w, 2027).length]).toEqual([1, 1]);
  });

  it("a withdrawal that may be on the other year's tab already isn't added, also when no other is of that year", async () => {
    const typed: Typed = { ...BANK, date: "30.12.2026", amount: 5550 };
    const w = await cashWorld([BANK, typed], [OPENING]);
    expect(await addLines(w, [withdrawal("02.01.2027", 5550)])).toEqual({ is: "done", change: null, added: 0 });
    expect([shown(w).length, shown(w, 2027).length]).toEqual([2, 1]);
  });

  it("when only the first year's lines land, the answer counts them and undo takes them back", async () => {
    const w = await cashWorld([BANK], [OPENING]);
    const next = w.ports.sheet("demo-2027");
    // Two equal ones that never landed keep it as little as one does.
    for (const missing of [["05.01.2027"], ["05.01.2027", "05.01.2027"]]) {
      next.throwOnBatch = refusal(500);
      const added = await addLines(w, [
        withdrawal("30.12.2026", 7000),
        ...missing.map((date) => withdrawal(date, 6000)),
      ]);
      next.throwOnBatch = null;
      expect(added).toMatchObject({ is: "part", added: 1 });
      expect([shown(w).length, shown(w, 2027).length]).toEqual([2, 1]);
      expect(await undoCash(w, (added as { change: string }).change)).toBeNull();
      expect([shown(w).length, shown(w, 2027).length]).toEqual([1, 1]);
    }
  });

  it("a receipt gets no new line while the payment waits on the other year's tab, and a choice beside any other there", async () => {
    const paid: Typed = { ...KIOSK, date: "30.12.2026" };
    const receipt = { ...KIOSK, date: "01.01.2027" };
    for (const vendor of [KIOSK.vendor, ""]) {
      const { w, scan } = await oneScan([BANK, { ...paid, vendor }], [OPENING]);
      const before = everything(w);
      const { plan } = await fileCash(w, scanAsk(scan, receipt));
      const words = vendor === "" ? "30.12.2026, €8.40" : "Example Kiosk, 30.12.2026, €8.40";
      expect(plan).toEqual({
        ok: false,
        why: `A payment on the Cash tab of 2026 fits this receipt: ${words}. If it's the same payment, ask support to put the receipt on that line. If not, correct the receipt's date.`,
      });
      expect(everything(w)).toBe(before);
    }
    for (const line of [
      { ...paid, receipt: "Paper" },
      { ...paid, vendor: "Example Arts" },
    ]) {
      const { w, scan } = await oneScan([BANK, line], [OPENING]);
      const { plan } = await fileCash(w, scanAsk(scan, receipt));
      const asks = expect.stringContaining(`${line.vendor}, 30.12.2026, €8.40. If it's another one`);
      expect(plan).toMatchObject({
        ok: true,
        outcome: { kind: "choose", asks, choices: [{ label: "New Cash Line" }] },
      });
      await filedCash(w, scanAsk(scan, receipt), { choose: chosen(0) });
      expect([shown(w).length, shown(w, 2027).length]).toEqual([2, 2]);
    }
    // Beside two lines of its own year, New Cash Line is refused, and either line is not.
    const twice = [receipt, { ...receipt, vendor: "Example Arts" }];
    const pick =
      (at: number) =>
      ({ outcome }: { outcome: CashLineOutcome }) => {
        if (outcome.kind !== "choose") throw new Error(outcome.kind);
        return outcome.choices[at]!.files;
      };
    const beside = await oneScan([BANK, paid], [OPENING, ...twice]);
    const before = everything(beside.w);
    const { checked } = await fileCash(beside.w, scanAsk(beside.scan, receipt), { choose: pick(2) });
    expect(checked).toMatchObject({ ok: false, why: expect.stringContaining("on the Cash tab of 2026 fits") });
    expect(everything(beside.w)).toBe(before);
    await filedCash(beside.w, scanAsk(beside.scan, receipt), { choose: pick(1) });

    // Its own year's line has a receipt: no copy, while the payment waits on the other tab.
    const filed = await oneScan([BANK, paid], [OPENING, { ...receipt, receipt: "Paper" }]);
    const { plan } = await fileCash(filed.w, scanAsk(filed.scan, receipt));
    expect(plan).toMatchObject({ ok: false, why: expect.stringContaining("on the Cash tab of 2026 fits") });

    // Typed there after the check, the write's own look still sees it.
    const late = await oneScan([BANK], [OPENING]);
    const written = await fileCash(late.w, scanAsk(late.scan, receipt), { between: () => typeLine(late.w, paid) });
    expect(written.filed).toMatchObject({ is: "refused", why: expect.stringContaining("Cash tab of 2026 fits") });
    expect([shown(late.w, 2027).length, await changesOf(late.w)]).toEqual([1, []]);

    // Four days apart, it is another payment.
    const { w, scan } = await oneScan([BANK, { ...paid, date: "28.12.2026" }], [OPENING]);
    await filedCash(w, scanAsk(scan, receipt));
    expect(shown(w, 2027)).toHaveLength(2);
  });
});

describe("what reaches it", () => {
  const CASH = "src/tools/receipts-inbox/cash.ts";
  const ADD_LINE = "src/shared/cash-book/add-line.ts";
  /**
   * The app's click for a receipt, the bank import's step for withdrawals and the Cash page's card for them. What reaches
   * each: app-cash-receipt.test.ts, app-import-cash-lines.test.ts and app-cash-waiting.test.ts. cash-lines.ts takes a type.
   */
  const CLICK = "src/app/server/cash-receipt.ts";
  const LINES = ["src/app/server/cash-waiting.ts", "src/app/server/import-cash-lines.ts"];
  const OWN = ["src/app/server/cash-lines.ts", CLICK, ...LINES];

  it("no file in src/ or scripts/ imports or names it but those three, so no other route, run, tool or entry point can write a Cash line", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    for (const f of [CASH, ADD_LINE, CLICK]) expect(files).toContain(f);
    const edges = [...fileEdges("src").edges, ...fileEdges("scripts").edges];
    const from = edges.filter((e) => e.to === CASH).map((e) => e.from);
    expect([...new Set(from)].sort()).toEqual(OWN);
    const naming = (names: RegExp) => files.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    const names = /receipts-inbox\/cash["'`.]|\b(?:fileOnCashTab|addCashLines|planCash|checkCash|checkCashLines)\b/;
    expect(naming(names)).toEqual([...OWN, CASH]);
    expect(naming(/\b(?:checkCashLines|addCashLines)\b/)).toEqual([...LINES, CASH]);
    expect(naming(/\b(?:fileOnCashTab|planCash|checkCash)\b/)).toEqual([CLICK, CASH]);
    // Undo asks it only for a tab's last filled row.
    expect(naming(/\bplaceLines\b/)).toEqual([ADD_LINE, CASH]);
  });
});
