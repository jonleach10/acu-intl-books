// The Cash page's card for cash withdrawals that aren't on the Cash tab: what it shows of each, and the admin's click that
// adds the ones they chose, through the app's own routes on the fakes.
// Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CashAddBody, CashAdded, CashNotAdded, CashWaiting, UndoPreview } from "../src/app/api";
import { CASH_WAITING_SAYS } from "../src/app/server/cash-waiting";
import { stuckView } from "../src/app/server/problems";
import { bankCsv, type CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { germanAmount } from "../src/sandbox/demo-data/bookings";
import { cell, headerRow, sheetRow } from "../src/sandbox/fakes/sheets";
import { bankStatementsPath, resolveDriveTarget } from "../src/shared/config";
import {
  atLook,
  buildApp,
  demoFakes,
  FINANCE,
  get,
  plantSupportRun,
  post,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { ACCOUNT, booking } from "./helpers/bank-import";
import { BANK, lineShown, shownOn, type Typed, typeLineOn } from "./helpers/cash-world";
import { listSheets, placeTestCopies } from "./helpers/settings";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const NEXT = "demo-2027";
const OCTOBER = "(10) October 2026";
type Ready = Extract<CashWaiting, { state: "ready" }>;

interface Bank {
  date: string;
  amount: string;
  /** The card fee a kept export names: 0 for none, null for a withdrawal that no export has. */
  fee: number | null;
}
const KNOWN: Bank = { date: "20.10.2026", amount: "€55.50", fee: 444 };
const UNKNOWN: Bank = { date: "21.10.2026", amount: "€66.60", fee: null };
const ROUND: Bank = { date: "22.10.2026", amount: "€555.00", fee: 0 };

const cents = (amount: string): number => Number(amount.replace(/[€.,]/g, ""));
const inExport = ({ date, amount, fee }: Bank): CsvBooking => ({
  ...booking(date, "EXAMPLE ATM 12 MUSTERSTADT", -cents(amount)),
  type: "Cash deposit/withdrawal",
  bookingText: `EXAMPLE ATM 12 MUSTERSTADT DE00123456780000000000${
    fee ? ` Entgelt Karteneinsatz: ${germanAmount(fee)} EUR` : ""
  }`,
});

/** On 20 January, with both years open: these withdrawals on their month tabs, and these lines on 2026's Cash tab. */
async function world(bank: readonly Bank[], lines: readonly Typed[] = [BANK]) {
  const on = demoFakes(new Date("2027-01-20T09:00:00.000Z"));
  const { fakes } = on;
  const [last, next] = [fakes.sheet(FINANCE), fakes.sheet(NEXT)];
  const row = ({ date, amount }: Bank) =>
    sheetRow({ date, amount, vendor: "EXAMPLE CASH POINT DE00123456780000000000", category: "CASH WITHDRAW" });
  const inYear = (year: string) => bank.filter((b) => b.date.endsWith(year)).map(row);
  const others = bank.filter((b) => !/202[67]$/.test(b.date)).map(row);
  await last.addMonth(OCTOBER, [row({ ...KNOWN, date: BANK.date, amount: "€100.00" }), ...inYear("2026"), ...others]);
  await next.addMonth("(1) January 2027", inYear("2027"));
  for (const sheets of [last, next]) await sheets.addTab("Cash");
  for (const line of lines) await typeLineOn(last, line);
  await fakes.sheet(TOOL).addTab("Vendors", [headerRow([])]);
  placeTestCopies(fakes.drive, PROGRAM, NEXT);
  await listSheets(fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
  const kept = bank.filter((b) => b.fee !== null).map(inExport);
  const folder = bankStatementsPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2026, "Bank statements");
  const text = new TextEncoder().encode(bankCsv(ACCOUNT, kept));
  if (kept.length > 0) fakes.drive.putFile(fakes.drive.addPath(folder), "kept.csv", text, "text/csv");
  const built = buildApp({ on });
  const read = async () => (await (await get(built.app, "/api/cash/withdrawals")).json()) as CashWaiting;
  return {
    ...{ ...built, last, next, read },
    ready: async () => {
      const waiting = await read();
      if (waiting.state !== "ready") throw new Error(JSON.stringify(waiting));
      return waiting;
    },
    add: async (body: unknown) => {
      const res = await post(built.app, "/api/cash/withdrawals", body);
      return { status: res.status, body: (await res.json()) as CashAdded & CashNotAdded };
    },
  };
}

const brief = ({ lines }: Ready) => lines.map((l) => [l.date, l.amount, l.split, l.addsCents]);
const chosen = ({ digest, lines }: Ready, cash: Record<number, number> = {}): CashAddBody => ({
  digest,
  lines: lines.map(({ id }, i) => ({ id, ...(cash[i] === undefined ? {} : { cashCents: cash[i] }) })),
});
const withdrawn = (date: string, amount: number): Typed => ({
  ...{ kind: "withdrawal", date, vendor: "Cash withdrawal", amount, receipt: "N/A" },
});
const fee = (date: string, amount: number): Typed => ({ ...withdrawn(date, amount), kind: "fee" });

describe("what waits", () => {
  it("is each withdrawal with no line, with how its amount splits by the bank files kept, and nothing is written", async () => {
    const w = await world([ROUND, KNOWN, UNKNOWN, { date: "05.01.2027", amount: "€77.70", fee: null }]);
    const before = w.fakes.spreadsheets.journal.length;
    const waiting = await w.ready();
    expect(brief(waiting)).toEqual([
      ["20.10.2026", "€55.50", { cash: "€51.06", fee: "€4.44" }, 5106],
      ["21.10.2026", "€66.60", null, null],
      ["22.10.2026", "€555.00", { cash: "€555.00", fee: null }, 55500],
      ["05.01.2027", "€77.70", null, null],
    ]);
    expect(waiting.lines.map((l) => l.mayBe)).toEqual([null, null, null, null]);
    expect(waiting.balances).toEqual([
      { year: 2026, cents: 10000 },
      { year: 2027, cents: 0 },
    ]);
    expect(waiting.notes).toEqual([]);
    expect(JSON.stringify(waiting)).not.toMatch(/CASH POINT|EXAMPLE|DE00|October 2026/);
    expect(w.fakes.spreadsheets.journal).toHaveLength(before);
  });

  it("doesn't know the fee of a round amount that no file has, nor of two alike whose files differ", async () => {
    const twins = [KNOWN, { ...KNOWN, fee: 555 }];
    const w = await world([{ ...ROUND, fee: null }, ...twins]);
    expect((await w.ready()).lines.map((l) => l.split)).toEqual([null, null, null]);
  });

  it("names the line that may be it, or its card fee, also when that fee isn't known", async () => {
    const typed = [withdrawn("18.10.2026", 5106), fee("19.10.2026", 1110)];
    const { lines } = await (await world([KNOWN, { ...UNKNOWN, amount: "€222.00" }], [BANK, ...typed])).ready();
    expect(lines.map((l) => l.mayBe)).toEqual([
      { is: "withdrawal", date: "18.10.2026", amount: "€51.06" },
      { is: "fee", date: "19.10.2026", amount: "€11.10" },
    ]);
  });

  it("says that a card fee is on the tab already, and then the whole amount goes on the balance", async () => {
    const { lines } = await (await world([UNKNOWN], [BANK, fee("21.10.2026", 555)])).ready();
    expect(lines).toMatchObject([
      { split: { cash: "€61.05", fee: "€5.55" }, addsCents: 6660, isFeeThere: true, mayBe: null },
    ]);
  });

  it("warns of all but one of those that look the same, and of each once one is on the tab or may be", async () => {
    const same = { is: "same", date: "20.10.2026", amount: "€55.50" };
    const doubts = async (...typed: Typed[]) =>
      (await (await world([KNOWN, KNOWN, ROUND], [BANK, ...typed])).ready()).lines.map((l) => l.mayBe);
    expect(await doubts()).toEqual([null, same, null]);
    expect(await doubts(withdrawn("20.10.2026", 5550), fee("20.10.2026", 444))).toEqual([same, null]);
    expect(await doubts(withdrawn("18.10.2026", 5550))).toEqual([
      same,
      { is: "withdrawal", date: "18.10.2026", amount: "€55.50" },
      null,
    ]);
    // Choosing it says that the cash was taken out twice.
    const w = await world([KNOWN, KNOWN], [BANK, withdrawn("20.10.2026", 5550), fee("20.10.2026", 444)]);
    expect((await w.add(chosen(await w.ready()))).body).toMatchObject({ withdrawals: 1, fees: 1 });
    expect((await w.ready()).lines).toEqual([]);
  });

  it("names one typed with the bank's whole amount and no card fee, and none that may well have no fee", async () => {
    const typed = [withdrawn("20.10.2026", 5550), withdrawn("21.10.2026", 6660), withdrawn("22.10.2026", 55500)];
    const { notes, lines } = await (await world([KNOWN, UNKNOWN, { ...ROUND, fee: null }], [BANK, ...typed])).ready();
    expect(lines).toEqual([]);
    expect(notes).toEqual([
      "The withdrawal of 20.10.2026, €55.50, is on the Cash tab without its card fee of €4.44, so the balance may be too high. Ask support to add it.",
      "The withdrawal of 21.10.2026, €66.60, is on the Cash tab without its card fee, so the balance may be too high. Ask support to add it.",
    ]);
  });

  it("names one on the tab beside a card fee of its day that has another amount and may be its own", async () => {
    const kiosk: Typed = { kind: "payment", date: "12.10.2026", vendor: "Example Kiosk", amount: 888 };
    const typed = [BANK, withdrawn("20.10.2026", 5550), kiosk, fee("20.10.2026", 333)];
    expect(await (await world([KNOWN], typed)).ready()).toMatchObject({
      lines: [],
      notes: [
        "The withdrawal of 20.10.2026, €55.50, is on the Cash tab, but its card fee may be missing: the tab has one of 20.10.2026, €3.33, that may be its own. Ask support to look at both.",
      ],
    });
  });

  it("names one with no date to go by, says when Drive didn't give every file, and why none can be shown", async () => {
    const w = await world([UNKNOWN, KNOWN, { date: "soon", amount: "€22.20", fee: null }]);
    w.fakes.drive.readBytes = () => Promise.reject(new Error("Drive is down"));
    const { notes, lines } = await w.ready();
    expect(notes).toEqual([CASH_WAITING_SAYS.noDate("€22.20", "October 2026"), CASH_WAITING_SAYS.filesUnread]);
    expect(lines.map((l) => l.split)).toEqual([null, null]);

    const unread = await world([KNOWN], [{ ...BANK, date: "19.10.2026", amount: "1O0", balance: "€100.00" }]);
    expect(await unread.read()).toEqual({
      state: "refused",
      why: "The amount of a line of 19.10.2026 on the Cash 2026 tab can't be read. Ask support to correct it.",
    });
  });

  it("keeps a problem when it can't be read", async () => {
    const w = await world([KNOWN]);
    w.last.readTabs = () => Promise.reject(new Error("socket hang up: EXAMPLE ATM"));
    const res = await get(w.app, "/api/cash/withdrawals");
    expect(res.status).toBe(502);
    const { error, problemId } = (await res.json()) as { error: string; problemId: string };
    expect(error).toContain("Couldn't look for cash withdrawals that aren't on the Cash tab.");
    expect(stuckView(w.ctx.problems.get(problemId)!).title).toBe("Looking for cash withdrawals didn't work");
    expect(JSON.stringify([w.served, error])).not.toMatch(/EXAMPLE ATM/);
  });
});

describe("adding the chosen ones", () => {
  it("adds each with its card fee, all one Change, which the app's undo takes back", async () => {
    const w = await world([KNOWN, UNKNOWN, ROUND]);
    const waiting = await w.ready();
    const { status, body } = await w.add(chosen(waiting, { 1: 6105 }));
    expect([status, body]).toEqual([200, { withdrawals: 3, fees: 2, change: expect.any(String) }]);
    const lines = [
      lineShown(BANK, 10000),
      lineShown(withdrawn("20.10.2026", 5550), 15550),
      lineShown(fee("20.10.2026", 444), 15106),
      lineShown(withdrawn("21.10.2026", 6660), 21766),
      lineShown(fee("21.10.2026", 555), 21211),
      lineShown(withdrawn("22.10.2026", 55500), 76711),
    ];
    expect(shownOn(w.last)).toEqual(lines);
    expect((await w.ready()).lines).toEqual([]);
    const { changes } = await readLog(w.fakes, w.toolFolder, 2027);
    expect([...changes.keys()]).toEqual([body.change]);

    const undo = `/api/undo/changes/${body.change}`;
    const { digest } = (await (await get(w.app, undo)).json()) as UndoPreview;
    expect((await post(w.app, undo, { digest })).status).toBe(200);
    expect(shownOn(w.last)).toEqual(lines.slice(0, 1));
    expect(brief(await w.ready())).toEqual(brief(waiting));
  });

  it("takes a line that landed without its N/A for the withdrawal's own, and names it, but none that was typed so", async () => {
    const w = await world([KNOWN, ROUND], [BANK, { ...withdrawn("22.10.2026", 55500), receipt: "" }]);
    expect((await w.add(chosen(await w.ready()))).status).toBe(200);
    expect((await w.ready()).notes).toEqual([]);
    // As when the app stops between the line's own cells and the rest.
    const lines = w.last.tab("Cash").grid.slice(-2);
    for (const line of lines) line[6] = cell("");
    const after = await w.ready();
    expect(after.lines).toEqual([]);
    expect(after.notes).toEqual([
      "The withdrawal of 20.10.2026, €55.50, is on the Cash tab, but the app stopped before it was done with it: N/A is missing under Receipt. Ask support to add it.",
    ]);
  });

  it("whose N/A Google refuses: they are in, it says what isn't and keeps a problem, and undo takes them back", async () => {
    const w = await world([KNOWN]);
    const body = chosen(await w.ready());
    const writeCells = w.last.writeCells.bind(w.last);
    w.last.writeCells = () => Promise.reject(Object.assign(new Error("EXAMPLE ATM: not allowed"), { status: 403 }));
    const { status, body: said } = await w.add(body);
    w.last.writeCells = writeCells;
    expect([status, said]).toEqual([
      200,
      {
        ...{ withdrawals: 1, fees: 1, change: expect.any(String), problemId: expect.any(String) },
        missed: expect.stringMatching(/^The lines for cash withdrawals are on the Cash tab, but some may not say N\/A/),
      },
    ]);
    expect(w.ctx.problems.get(said.problemId!)).toMatchObject({ run: { what: "Adding cash withdrawals" } });
    expect(JSON.stringify([said, w.served])).not.toMatch(/EXAMPLE ATM/);
    expect(shownOn(w.last).map((r) => r[6])).toEqual(["", "", ""]);
    expect(await w.ready()).toMatchObject({ lines: [], notes: [CASH_WAITING_SAYS.stoppedShort("20.10.2026, €55.50")] });

    const undo = `/api/undo/changes/${said.change}`;
    const { digest } = (await (await get(w.app, undo)).json()) as UndoPreview;
    expect((await post(w.app, undo, { digest })).status).toBe(200);
    expect(shownOn(w.last)).toEqual([lineShown(BANK, 10000)]);
  });

  it("when the app stops between a line's two writes, it isn't offered again, and is named", async () => {
    const w = await world([KNOWN]);
    const body = chosen(await w.ready());
    const batchUpdate = w.last.batchUpdate.bind(w.last);
    const gone = () => Promise.reject(new Error("The app is gone"));
    const calls = ["listTabs", "readCells", "readTabs", "writeCells", "batchUpdate"] as const;
    w.last.batchUpdate = async (requests) => {
      await batchUpdate(requests);
      for (const call of calls) w.last[call] = gone;
    };
    expect(await w.add(body)).toMatchObject({ status: 200, body: { missed: expect.any(String) } });
    for (const call of calls) Reflect.deleteProperty(w.last, call);
    expect(shownOn(w.last)).toHaveLength(3);
    const { changes } = await readLog(w.fakes, w.toolFolder, 2027);
    expect([...changes.values()].flatMap((c) => c.rows).filter((r) => r.column === "Receipt")).toEqual([]);
    expect(await w.ready()).toMatchObject({ lines: [], notes: [CASH_WAITING_SAYS.stoppedShort("20.10.2026, €55.50")] });
  });

  it("says nothing of a line that a person typed after Google had refused the app's own", async () => {
    const w = await world([KNOWN]);
    w.last.throwOnBatch = Object.assign(new Error("not allowed"), { status: 403 });
    expect((await w.add(chosen(await w.ready()))).status).toBe(502);
    w.last.throwOnBatch = null;
    for (const line of [withdrawn("20.10.2026", 5550), fee("20.10.2026", 444)])
      await typeLineOn(w.last, { ...line, receipt: "" });
    expect(await w.ready()).toMatchObject({ lines: [], notes: [] });
  });

  it("says so when somebody types in the same row at that very moment, and adds no N/A to it", async () => {
    const w = await world([KNOWN]);
    const body = chosen(await w.ready());
    const batchUpdate = w.last.batchUpdate.bind(w.last);
    w.last.batchUpdate = async (requests) => {
      await batchUpdate(requests);
      w.last.tab("Cash").grid[1]![1] = cell("Example Florist");
    };
    const { status, body: said } = await w.add(body);
    expect(status).toBe(502);
    expect(said.error).toMatch(
      /^Adding the cash withdrawals stopped half way\. Somebody changed the Cash tab at the same/,
    );
    expect(said.problemId).toEqual(expect.any(String));
    expect(shownOn(w.last).map((r) => r[6])).toEqual(["", "", ""]);
  });

  it("adds only those, and one that may be there already once the admin chooses it", async () => {
    const w = await world([KNOWN, ROUND], [BANK, withdrawn("18.10.2026", 5106)]);
    const waiting = await w.ready();
    const { status } = await w.add({ digest: waiting.digest, lines: [{ id: waiting.lines[0]!.id }] });
    expect(status).toBe(200);
    expect(shownOn(w.last).map((r) => r[2])).toEqual(["€100.00", "€51.06", "€55.50", "€4.44"]);
    expect((await w.ready()).lines.map((l) => l.date)).toEqual(["22.10.2026"]);
  });

  it("adds the card fee the admin gave beside another one of that day, whose fee line stays its own", async () => {
    const other: Bank = { ...UNKNOWN, amount: "€55.50" };
    for (const bank of [
      [other, UNKNOWN],
      [UNKNOWN, other],
    ]) {
      const w = await world(bank, [BANK, withdrawn("21.10.2026", 5550), fee("21.10.2026", 444)]);
      const waiting = await w.ready();
      expect(waiting.lines).toMatchObject([{ amount: "€66.60", split: null, isFeeThere: false, mayBe: null }]);
      expect((await w.add(chosen(waiting, { 0: 6105 }))).body).toMatchObject({ withdrawals: 1, fees: 1 });
      expect((await w.ready()).balances[0]!.cents).toBe(waiting.balances[0]!.cents! + 6105);
    }
  });

  it("adds one that is another than the line that may be it with its own card fee, and leaves that line's alone", async () => {
    const w = await world([KNOWN], [BANK, withdrawn("20.10.2026", 5000), fee("20.10.2026", 444)]);
    const waiting = await w.ready();
    expect(waiting.lines).toMatchObject([{ addsCents: 5106, mayBe: { is: "withdrawal", amount: "€50.00" } }]);
    expect((await w.add(chosen(waiting))).body).toMatchObject({ withdrawals: 1, fees: 1 });
    expect((await w.ready()).balances[0]!.cents).toBe(waiting.balances[0]!.cents! + 5106);
  });

  it("asks about a card fee of that day whose amount isn't the one known, and adds its own once it is another's", async () => {
    const kiosk: Typed = { kind: "payment", date: "12.10.2026", vendor: "Example Kiosk", amount: 888 };
    const w = await world([KNOWN], [BANK, kiosk, fee("20.10.2026", 333)]);
    const waiting = await w.ready();
    expect(waiting.lines).toMatchObject([
      { addsCents: 5106, isFeeThere: false, mayBe: { is: "fee", date: "20.10.2026", amount: "€3.33" } },
    ]);
    expect((await w.add(chosen(waiting))).body).toMatchObject({ withdrawals: 1, fees: 1 });
    expect((await w.ready()).balances[0]!.cents).toBe(waiting.balances[0]!.cents! + 5106);
  });

  it("refuses when what it would write isn't what the card showed, with nothing written", async () => {
    const kiosk: Typed = { kind: "payment", date: "20.10.2026", vendor: "Example Kiosk", amount: 444 };
    const w = await world([KNOWN], [BANK, kiosk, { ...kiosk, date: "12.10.2026", amount: 888 }]);
    const body = chosen(await w.ready());
    // Somebody makes the kiosk's line a card fee just after the click has looked: the tab's end is as it was.
    const readTabs = w.last.readTabs.bind(w.last);
    let reads = 0;
    w.last.readTabs = async (titles) => {
      if (titles.join() === "Cash" && ++reads === 2) w.last.tab("Cash").grid[1]![4] = cell("CARD FEE");
      return readTabs(titles);
    };
    expect(await w.add(body)).toEqual({ status: 409, body: { error: CASH_WAITING_SAYS.notAsShown } });
    expect(shownOn(w.last)).toHaveLength(3);
  });

  it("puts what was all cash there with no card fee, and each on its own year's tab", async () => {
    const w = await world([UNKNOWN, { date: "05.01.2027", amount: "€77.70", fee: null }]);
    const { body } = await w.add(chosen(await w.ready(), { 0: 6660, 1: 7215 }));
    expect(body).toMatchObject({ withdrawals: 2, fees: 1 });
    expect([shownOn(w.last).length, shownOn(w.next).map((r) => r[2])]).toEqual([2, ["€77.70", "€5.55"]]);
  });

  it("refuses the cash it can't be, a card fee that may be there by now, and what is no request", async () => {
    const w = await world([UNKNOWN], [BANK, fee("18.10.2026", 5994)]);
    const waiting = await w.ready();
    expect(waiting.lines[0]!.mayBe).toBeNull();
    for (const cash of [undefined, 0, -111, 6661]) {
      const { status, body } = await w.add(chosen(waiting, cash === undefined ? {} : { 0: cash }));
      expect([status, body.error]).toEqual([422, CASH_WAITING_SAYS.notTheCash("21.10.2026", "€66.60")]);
    }
    expect(await w.add(chosen(waiting, { 0: 666 }))).toMatchObject({
      status: 422,
      body: { error: CASH_WAITING_SAYS.feeMayBeThere("21.10.2026") },
    });
    const { id } = waiting.lines[0]!;
    const { digest } = waiting;
    for (const body of [null, {}, { digest, lines: [] }, { digest, lines: [{ id }, { id }] }, { digest, lines: [{}] }])
      expect((await w.add(body)).status).toBe(400);
    expect(await w.add({ digest, lines: [{ id: "another" }] })).toMatchObject({ status: 409 });
    expect(shownOn(w.last)).toHaveLength(2);
  });

  it("refuses when the tab changed since, before the click or in its last moment, with nothing written", async () => {
    const w = await world([KNOWN]);
    const body = chosen(await w.ready());
    const kiosk: Typed = { kind: "payment", date: "12.10.2026", vendor: "Example Kiosk", amount: 888 };
    await typeLineOn(w.last, kiosk);
    expect(await w.add(body)).toEqual({ status: 409, body: { error: CASH_WAITING_SAYS.changed } });

    const again = chosen(await w.ready());
    const typing: Promise<void>[] = [];
    atLook(w.fakes, 2, () => void typing.push(typeLineOn(w.last, kiosk)));
    const { status, body: said } = await w.add(again);
    await Promise.all(typing);
    expect([status, Object.keys(said)]).toEqual([409, ["error"]]);
    expect(shownOn(w.last)).toHaveLength(3);
  });

  it("is refused while a run is going", async () => {
    const w = await world([KNOWN]);
    const body = chosen(await w.ready());
    plantSupportRun(w.fakes);
    expect((await w.add(body)).status).toBe(409);
    expect(shownOn(w.last)).toHaveLength(1);
  });

  it("keeps a problem when Google stops it half way, and names the change that undo takes back", async () => {
    const w = await world([KNOWN, { date: "05.01.2027", amount: "€77.70", fee: null }]);
    const body = chosen(await w.ready(), { 1: 7215 });
    w.next.throwOnBatch = Object.assign(new Error("EXAMPLE ATM: not allowed"), { status: 403 });
    const { status, body: said } = await w.add(body);
    expect(status).toBe(502);
    expect(said.error).toMatch(
      /^Adding the cash withdrawals stopped half way\. .*2 lines for cash withdrawals couldn't/,
    );
    expect(said.error).not.toMatch(/EXAMPLE/);
    expect(w.ctx.problems.get(said.problemId!)).toMatchObject({ run: { what: "Adding cash withdrawals" } });
    expect(shownOn(w.last)).toHaveLength(3);
    const { confirm } = (await (await get(w.app, `/api/undo/changes/${said.change}`)).json()) as UndoPreview;
    expect(confirm).not.toBeNull();
  });
});

describe("what reaches it", () => {
  // It adds lines to the Cash tab: a one-way door, open to the admin's click alone.
  it("is its place in the app, and that its routes: no run, tool, script or other route can add by it", () => {
    const APP = "src/app/server";
    const [CARD, PLACE, ROUTE] = [`${APP}/cash-waiting.ts`, `${APP}/cash-card.ts`, `${APP}/routes/cash-waiting.ts`];
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    for (const f of [CARD, PLACE, ROUTE]) expect(files).toContain(f);
    const edges = [...fileEdges("src").edges, ...fileEdges("scripts").edges];
    const importers = (of: string) => [...new Set(edges.flatMap((e) => (e.to === of ? [e.from] : [])))].sort();
    // The card takes its place's types.
    expect([importers(CARD), importers(PLACE)]).toEqual([[PLACE], [CARD, ROUTE]]);
    expect(importers(ROUTE)).toEqual([`${APP}/routes.ts`]);
    const naming = (names: RegExp) => files.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(naming(/\bCASH_CARD\b/)).toEqual([PLACE, ROUTE]);
  });
});
