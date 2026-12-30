// A receipt goes on one line only, of the bank's or of the Cash tab, whichever open year each is in. Both filings are the
// app's own clicks on one small program, on the fakes. Synthetic data only.

import { describe, expect, it } from "vitest";
import { BY_HAND_SAYS } from "../src/tools/receipts-inbox/by-hand";
import { CASH_SAYS } from "../src/tools/receipts-inbox/cash";
import { doIt, type HandWorld, lineAt, planNow, settle } from "./helpers/by-hand-world";
import {
  addLines,
  BANK,
  type CashWorld,
  cashWorld,
  fileCash,
  filedCash,
  gridOf,
  scanAsk,
  shown,
  type Typed,
  undoCash,
  withdrawal,
} from "./helpers/cash-world";
import { addScan, bankLine, isInInbox, NOVEMBER, OCTOBER, runStep } from "./helpers/file-step-world";
import { folderPaths } from "./helpers/scan-files";

const PAID: Typed = { kind: "payment", date: "04.01.2027", vendor: "Musterstadt Kiosk", amount: 2222 };
const OPENING: Typed = { ...BANK, date: "01.01.2027", category: "", details: "CASH CARRIED OVER", amount: 3330 };

/** A bank line on a month tab of 2026, as a click names it. */
function bankLineOn(w: HandWorld, tab: string, date: string, vendor = PAID.vendor, amount = "€22.22") {
  const { grid } = w.sheets.tab(tab);
  grid.push(bankLine([date, vendor, amount]));
  return lineAt(w, tab, grid.length);
}

/** What is asked of the world's own year, asked of 2026 while 2027 is open too. */
const of2026 = <T>(w: CashWorld, ask: () => T): T => {
  const { year } = w;
  w.year = 2026;
  try {
    return ask();
  } finally {
    w.year = year;
  }
};

/** A scan in 2026's inbox. */
const scanOf = (w: CashWorld, name: string, date: string, content = name) =>
  of2026(w, () => addScan(w, name, { vendor: PAID.vendor, amount: "€22.22", date }, {}, content));
const waits = (w: CashWorld, scan: string) => of2026(w, () => isInInbox(w, scan));

/** Google fails each move until the function it gives is called. */
function noMoves(w: CashWorld): () => void {
  const move = w.drive.moveFile.bind(w.drive);
  w.drive.moveFile = () => Promise.reject(Object.assign(new Error("Google is down"), { status: 500 }));
  return () => void (w.drive.moveFile = move);
}

describe("a receipt in one year's inbox, on the other year's Cash tab, whose file didn't move", () => {
  async function halfFiled() {
    const w = await cashWorld([BANK], [OPENING]);
    const scan = scanOf(w, "Scan 0001", PAID.date);
    await settle(w);
    const allow = noMoves(w);
    const { filed } = await fileCash(w, scanAsk(scan, PAID));
    allow();
    expect([filed?.is, waits(w, scan), shown(w, 2027).at(-1)![6]]).toEqual(["part", true, "receipt"]);
    return { w, scan, change: (filed as { change: string }).change };
  }

  it("goes on no bank line and isn't set aside, and its filing can still be undone", async () => {
    const { w, scan, change } = await halfFiled();
    const line = bankLineOn(w, OCTOBER, "30.10.2026");
    const onCash = { ok: false, why: BY_HAND_SAYS.onCashLine };
    expect(await planNow(w, { do: "file", scan, line })).toEqual(onCash);
    expect(await planNow(w, { do: "set aside", scan, reason: "not-ours" })).toEqual(onCash);
    expect(await planNow(w, { do: "not this line", scan, lines: [line] })).toEqual(onCash);

    expect(await undoCash(w, change)).toBeNull();
    expect(await planNow(w, { do: "file", scan, line })).toMatchObject({ ok: true });
  });

  it("is left out by the step that files receipts, also with a bank line named for it", async () => {
    const { w, scan } = await halfFiled();
    bankLineOn(w, OCTOBER, "30.10.2026");
    w.stored.set(scan, {
      read: { vendor: PAID.vendor, amount: "€22.22", date: "30.10.2026", kind: "receipt", paidBy: "card" },
      decisions: { target: { tab: OCTOBER, row: w.sheets.tab(OCTOBER).grid.length } },
    });
    w.year = 2026;
    const cash = [2026, 2027].map((year) => ({ title: "Cash", cells: gridOf(w, year) }));
    const { result } = await runStep(w, { cash });
    expect(result.leftOut).toEqual([{ fileId: scan, reason: "row-outside-month" }]);
    expect([waits(w, scan), w.sheets.tab(OCTOBER).grid.at(-1)![5]!.chipUris]).toEqual([true, []]);
  });
});

describe("two scans that are the same file, with their payments in different months", () => {
  const IN_OCTOBER: Typed = { ...PAID, date: "31.10.2026" };

  async function twice(next?: Typed[]) {
    const w = await cashWorld([BANK], next);
    const [first, second] = ["Scan 0001", "Scan 0002"].map((name) => scanOf(w, name, "31.10.2026", "The same file"));
    await settle(w);
    return { w, first: first!, second: second!, line: bankLineOn(w, NOVEMBER, "02.11.2026") };
  }

  it("the second can't go on the Cash tab once the first is on a bank line", async () => {
    const { w, first, second, line } = await twice();
    expect((await doIt(w, { do: "file", scan: first, line })).written.is).toBe("done");
    const { plan } = await fileCash(w, scanAsk(second, IN_OCTOBER));
    expect(plan).toEqual({
      ok: false,
      why: "The same file is on a bank line already: Musterstadt Kiosk, 02.11.2026, €22.22, November. If that is wrong, call support.",
    });
    expect(shown(w)).toHaveLength(1);
  });

  it("the second can't go on a bank line once the first is on the Cash tab, of this year or the next", async () => {
    for (const [cash, next] of [
      [IN_OCTOBER, undefined],
      [PAID, [OPENING]],
    ] as [Typed, Typed[] | undefined][]) {
      const { w, first, second, line } = await twice(next);
      await filedCash(w, scanAsk(first, cash));
      expect(await planNow(w, { do: "file", scan: second, line })).toEqual({
        ok: false,
        why: `The same file is on the Cash tab already: Musterstadt Kiosk, ${cash.date}, €22.22. If that is wrong, call support.`,
      });
    }
  });

  it("the second can't go on the Cash tab a second time, whatever its month", async () => {
    const { w, first, second } = await twice();
    await filedCash(w, scanAsk(first, IN_OCTOBER));
    const { plan } = await fileCash(w, scanAsk(second, { ...PAID, date: "09.11.2026", amount: 3330 }));
    expect(plan).toMatchObject({ ok: false, why: expect.stringContaining("The same file is on the Cash tab already") });
  });
});

describe("a cash withdrawal of January whose line somebody typed on December's Cash tab", () => {
  const TAKEN: Typed = { ...BANK, date: "02.01.2027", amount: 6660 };

  it("gets no second line on January's, whatever else is asked for with it", async () => {
    for (const others of [[], [withdrawal("30.12.2026", 5550)]]) {
      const w = await cashWorld([BANK, TAKEN], [OPENING]);
      const added = await addLines(w, [withdrawal(TAKEN.date, 6660), ...others]);
      expect(added).toMatchObject({ is: "done", added: others.length });
      expect([shown(w).length, shown(w, 2027).length]).toEqual([2 + others.length, 1]);
    }
  });

  it("is found also when the year beside it has no Cash tab, or an amount that can't be read", async () => {
    const w = await cashWorld([BANK], [OPENING]);
    w.sheets.tabs = w.sheets.tabs.filter((t) => t.title !== "Cash");
    expect(await addLines(w, [withdrawal(TAKEN.date, 6660)])).toMatchObject({ is: "done", added: 1 });

    const unread = await cashWorld([BANK, { ...TAKEN, amount: "66,6O", balance: "€166.60" }], [OPENING]);
    expect(await addLines(unread, [withdrawal(TAKEN.date, 6660)])).toEqual({
      is: "not checked",
      why: "The amount of a line of 02.01.2027 on the Cash 2026 tab can't be read. Ask support to correct it.",
    });
  });
});

describe("a scan that the other Mac files or sets aside while a click puts it on the Cash tab", () => {
  const IN_OCTOBER: Typed = { ...PAID, date: "31.10.2026" };
  const CHANGED = "Something about this receipt changed meanwhile. Read the page again.";

  async function oneScan() {
    const w = await cashWorld([BANK]);
    const scan = scanOf(w, "Scan 0001", IN_OCTOBER.date);
    await settle(w);
    return { w, scan, ask: scanAsk(scan, IN_OCTOBER) };
  }
  const folderOf = (w: CashWorld, name: string): string =>
    w.drive.addPath([...folderPaths(w)].find(([, path]) => path.at(-1)!.includes(name))![1]);
  const setAside = (w: CashWorld, scan: string) => {
    const file = w.drive.files.find((f) => f.id === scan)!;
    file.properties = { ...file.properties, "scan.v": "1", "scan.discarded": "Private" };
  };

  it("on a bank line while the click waits to make its month's folder: no Cash line, and it says why", async () => {
    const { w, scan, ask } = await oneScan();
    // November's folder is there, so the other click needs no lock.
    folderOf(w, "November 2026");
    const line = bankLineOn(w, NOVEMBER, "02.11.2026");
    const underLock = async () => {
      expect((await doIt(w, { do: "file", scan, line })).written.is).toBe("done");
    };
    const { filed } = await fileCash(w, ask, { underLock });
    expect(filed).toMatchObject({
      is: "part",
      done: [],
      left: ["Nothing is on the Cash tab.", CHANGED],
      isRefused: true,
    });
    expect(shown(w)).toHaveLength(1);
    expect(w.sheets.tab(NOVEMBER).grid.at(-1)![5]!.chipUris).toEqual([expect.stringContaining(scan)]);
  });

  it("just before the line's write, with its month's folder there: refused, with nothing written", async () => {
    const { w, scan, ask } = await oneScan();
    folderOf(w, "October 2026");
    const batch = w.sheets.onRead;
    const between = () => {
      w.sheets.onRead = (title, count, grid) => {
        batch?.(title, count, grid);
        if (title === "Cash") setAside(w, scan);
      };
    };
    const { filed } = await fileCash(w, ask, { between });
    expect(filed).toMatchObject({ is: "refused", why: CASH_SAYS.changed, plan: { why: BY_HAND_SAYS.setAside } });
    expect([shown(w).length, waits(w, scan)]).toEqual([1, true]);
  });

  it("once its line is in: its file stays, and nothing says to file it again", async () => {
    const { w, scan, ask } = await oneScan();
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = async (sheetId, writes) => {
      await write(sheetId, writes);
      setAside(w, scan);
    };
    const { filed } = await fileCash(w, ask);
    w.sheets.writeCells = write;
    expect(filed).toMatchObject({
      is: "part",
      left: [
        "Something about this receipt changed meanwhile, so its file wasn't moved.",
        "Undo this, which clears the line. Then read the page again.",
      ],
      isRefused: true,
    });
    expect(waits(w, scan)).toBe(true);
    expect(await undoCash(w, (filed as { change: string }).change)).toBeNull();
    expect(shown(w)).toHaveLength(1);
  });
});
