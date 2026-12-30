// The bank import's last step, which adds the cash withdrawals it has just imported and their card fees to the Cash tab:
// through the app's own import route on the fakes. What it adds and says, that it never adds an older one, and that nothing it
// meets fails the import. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CashAdded, CashWaiting, FinishPreview, ImportPreview, UndoPreview } from "../src/app/api";
import { NO_RULE } from "../src/app/server/cash-lines";
import { stuckView } from "../src/app/server/problems";
import { CASH_LINES_SAY, CASH_LINES_STEP, cashLinesWith } from "../src/app/server/import-cash-lines";
import { importBankFile } from "../src/app/server/import-run";
import { RUN_KINDS, type RunKindDef, type RunKinds } from "../src/app/server/runs";
import type { CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { germanAmount } from "../src/sandbox/demo-data/bookings";
import { type FakeSheets, sheetRow } from "../src/sandbox/fakes/sheets";
import { RULE_HEADERS } from "../src/shared/rules/read";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../src/shared/settings";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { events, gate, get, lockRecord, plantSupportRun, post, readLog } from "./helpers/app-context";
import { booking, csv, form, record, SEPTEMBER, SHOP, withCookie, type World, world } from "./helpers/bank-import";
import { BANK, lineShown, shownOn, type Typed, typeLineOn } from "./helpers/cash-world";
import { logRows } from "./helpers/log-rows";
import { tabCells } from "./helpers/rule-tabs";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";
import { twoYears } from "./helpers/two-years";

const ATM = "Example ATM";
const { waits: WAITS } = CASH_LINES_SAY;

/** A vendor rule and a Category for the bank's withdrawals. */
function withRule<W extends World>(w: W): W {
  const [, ...rule] = tabCells(RULE_HEADERS.Vendors, [
    { "Bank text starts with": "EXAMPLE ATM", Vendor: ATM, Category: "CASH WITHDRAW" },
  ]);
  w.tool.tab("Vendors").grid.push(...rule);
  const [, ...category] = tabCells(CATEGORIES_HEADERS, [
    { Category: "CASH WITHDRAW", "Used for": "Debit", "No receipt needed because": "cash withdrawal" },
  ]);
  w.tool.tab(CATEGORIES_TAB).grid.push(...category);
  w.finance.tab("Template").validation.options.push("CASH WITHDRAW");
  return w;
}

/** The app with the import record in the tool spreadsheet, as after go-live, and these lines on the Cash tab; null: no tab. */
async function ready(lines: readonly Typed[] | null = [], runKinds: RunKinds = RUN_KINDS): Promise<World> {
  const w = withRule(await world({ app: { runKinds } }));
  w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
  await w.tool.addTab(LEDGER_TAB, record());
  if (lines !== null) await w.finance.addTab("Cash");
  for (const line of lines ?? []) await typeLineOn(w.finance, line);
  return w;
}

/** The bank's booking of a withdrawal, whose amount has the card fee in it. */
const withdrawal = (day: string, cents: number, feeCents = 0): CsvBooking => ({
  ...booking(day, "EXAMPLE ATM 12 MUSTERSTADT", -cents),
  type: "Cash deposit/withdrawal",
  bookingText: `EXAMPLE ATM 12 MUSTERSTADT Karte Nr. 1234 56XX XXXX 0000 Bargeldauszahlung Debit${
    feeCents === 0 ? "" : ` Entgelt Karteneinsatz: ${germanAmount(feeCents)} EUR`
  }`,
});
const TAKEN = withdrawal("20.10.2026", 5550, 444);
/** Whole notes, so the file that names no fee says there is none. */
const ROUND = withdrawal("30.10.2026", 55500);
const LINE: Typed = { kind: "withdrawal", date: "20.10.2026", vendor: ATM, amount: 5550, receipt: "N/A" };
const FEE: Typed = { ...LINE, kind: "fee", amount: 444 };
const KIOSK: Typed = { kind: "payment", date: "21.10.2026", vendor: "Example Kiosk", amount: 888 };

const send = async (w: World, path: string, body: FormData) =>
  w.app.request(path, { method: "POST", headers: withCookie, body });
const preview = async (w: World, ...bookings: CsvBooking[]) =>
  (await (await send(w, "/api/import/preview", form(csv(...bookings)))).json()) as ImportPreview;

async function request(w: World, ...bookings: CsvBooking[]): Promise<Response> {
  const shown = await preview(w, ...bookings);
  if (shown.state !== "ready") throw new Error(shown.message);
  const body = form(csv(...bookings));
  body.set("digest", shown.digest);
  return send(w, "/api/import", body);
}
async function start(w: World, ...bookings: CsvBooking[]): Promise<string> {
  const res = await request(w, ...bookings);
  if (res.status !== 202) throw new Error(`${res.status} ${await res.text()}`);
  return ((await res.json()) as { runId: string }).runId;
}
/** How the run ended, and what the step said: null when the run had no such step. */
async function ended(w: World, runId: string) {
  const all = await events(w.app, runId);
  const at = all.findIndex((e) => e.type === "step" && e.name === CASH_LINES_STEP);
  const said = all.slice(at + 1).flatMap((e) => (e.type === "line" ? [e.text as string] : []));
  return { all, done: all.at(-1)!, said: at === -1 ? null : said };
}
const importFile = async (w: World, ...bookings: CsvBooking[]) => ended(w, await start(w, ...bookings));

/** The problem the last run's view names. */
const problemOf = (w: World) => w.ctx.problems.get(w.ctx.runs.view()!.problemId!)!;
const FINISHED = { outcome: "finished" };
/** Every import so far is in its record: the next one isn't refused. */
const isFinished = async (w: World) => expect((await preview(w, SHOP, TAKEN)).state).toBe("ready");

/** Google refuses the writes to this sheet's Cash tab, and no other. */
function refuseCash(sheets: FakeSheets): void {
  const batchUpdate = sheets.batchUpdate.bind(sheets);
  const { sheetId } = sheets.tab("Cash");
  sheets.batchUpdate = async (requests) => {
    if (requests.some((r) => r.updateCells?.start?.sheetId === sheetId))
      throw Object.assign(new Error("EXAMPLE ATM: not allowed"), { status: 403 });
    return batchUpdate(requests);
  };
}

describe("a file with a cash withdrawal", () => {
  it("puts it and its card fee on the Cash tab, after the import's own steps, with nothing of the bank's text", async () => {
    const w = await ready([BANK]);
    const { all, done, said } = await importFile(w, SHOP, TAKEN);
    expect(done).toMatchObject({ ...FINISHED, counts: { imported: 2, cashLines: 2 } });
    expect(done.message).toMatch(/^Imported 2 rows into September and October\./);
    expect(all.flatMap((e) => (e.type === "step" ? [e.name] : [])).at(-1)).toBe(CASH_LINES_STEP);
    expect(said).toEqual(["1 withdrawal and 1 card fee added"]);
    expect(shownOn(w.finance)).toEqual([lineShown(BANK, 10000), lineShown(LINE, 15550), lineShown(FEE, 15106)]);

    const log = await logRows(w.fakes, w.toolFolder);
    expect(log.at(-1)!.Why).toMatch(/; added 2 lines to the Cash tab$/);
    const cash = log.filter((r) => r.Tab === "Cash 2026");
    expect(cash).not.toEqual([]);
    expect(JSON.stringify([all, cash, shownOn(w.finance)])).not.toMatch(/EXAMPLE ATM|MUSTERSTADT|Karte|DE00/);
    await isFinished(w);
  });

  it("adds nothing for the same file again, nor for one that has it beside a new row, which has no such step", async () => {
    const w = await ready();
    await importFile(w, TAKEN);
    const before = shownOn(w.finance);
    expect(before).toHaveLength(2);
    expect((await request(w, TAKEN)).status).toBe(409);
    expect(await importFile(w, TAKEN, SHOP)).toMatchObject({ done: FINISHED, said: null });
    expect(shownOn(w.finance)).toEqual(before);
  });

  it("adds only the fee where support has typed the withdrawal, and says so when both are there", async () => {
    const w = await ready([LINE]);
    expect((await importFile(w, TAKEN)).said).toEqual(["1 card fee added"]);
    expect(shownOn(w.finance)).toEqual([lineShown(LINE, 5550), lineShown(FEE, 5106)]);

    const both = await ready([LINE, FEE]);
    expect((await importFile(both, TAKEN)).said).toEqual([CASH_LINES_SAY.allThere]);
    expect(shownOn(both.finance)).toHaveLength(2);
  });

  it("gives a second one of the same day and amount its own fee, and adds no second line for the first", async () => {
    const w = await ready();
    const first = withdrawal("20.10.2026", 55500);
    expect((await importFile(w, first)).said).toEqual(["1 withdrawal added"]);
    expect((await importFile(w, first, withdrawal("20.10.2026", 55500, 1665))).said).toEqual([
      "1 withdrawal and 1 card fee added",
    ]);
    expect(shownOn(w.finance).map((r) => r[2])).toEqual(["€555.00", "€555.00", "€16.65"]);
  });

  it.each([555, 444])("gives a new one its own card fee (%i cents) beside an earlier one of its day", async (cents) => {
    const w = await ready([BANK]);
    await importFile(w, TAKEN);
    const { said } = await importFile(w, TAKEN, withdrawal("20.10.2026", 6660, cents));
    expect(said).toEqual(["1 withdrawal and 1 card fee added"]);
    const own: Typed = { ...LINE, amount: 6660 };
    expect(shownOn(w.finance).slice(3)).toEqual([
      lineShown(own, 15106 + 6660),
      lineShown({ ...FEE, amount: cents }, 15106 + 6660 - cents),
    ]);
  });

  it("takes no shop payment of its day and amount for it, so it keeps its card fee", async () => {
    const [taken, shop] = [withdrawal("20.10.2026", 55500, 1665), booking("20.10.2026", "EXAMPLE SHOP", -55500)];
    for (const file of [
      [taken, shop],
      [shop, taken],
    ]) {
      const w = await ready();
      expect((await importFile(w, ...file)).said).toEqual(["1 withdrawal and 1 card fee added"]);
      expect(shownOn(w.finance).map((r) => r[2])).toEqual(["€555.00", "€16.65"]);
    }
  });

  it("over the year end puts each on its own year's tab, as one change", async () => {
    const w = withRule(await twoYears());
    w.next.tab("Template").validation.options.push("CASH WITHDRAW");
    for (const sheets of [w.finance, w.next]) await sheets.addTab("Cash");
    const { done, said } = await importFile(w, withdrawal("30.12.2026", 55500), withdrawal("04.01.2027", 8880, 444));
    expect([done.outcome, said]).toEqual(["finished", ["2 withdrawals and 1 card fee added"]]);
    const of = (line: Partial<Typed>): Typed => ({ ...LINE, ...line });
    expect(shownOn(w.finance)).toEqual([lineShown(of({ date: "30.12.2026", amount: 55500 }), 55500)]);
    expect(shownOn(w.next)).toEqual([
      lineShown(of({ date: "04.01.2027", amount: 8880 }), 8880),
      lineShown(of({ kind: "fee", date: "04.01.2027", amount: 444 }), 8436),
    ]);
    const { changes } = await readLog(w.fakes, w.toolFolder, 2027);
    expect([...changes.values()].filter((c) => c.why === "Cash withdrawals from the bank")).toHaveLength(1);
  });
});

describe("an older withdrawal", () => {
  const older = (over: Parameters<typeof sheetRow>[0]) =>
    sheetRow({ date: "10.09.2026", amount: "€55.50", category: "CASH WITHDRAW", vendor: ATM, ...over });

  it("is never added, by a file with none, which has no such step, nor by one with a withdrawal", async () => {
    const w = await ready();
    w.finance.tab(SEPTEMBER).grid.push(older({}), older({ amount: "€555.00" }), older({ date: "soon" }));
    expect(await importFile(w, SHOP)).toMatchObject({ done: FINISHED, said: null });
    expect(shownOn(w.finance)).toEqual([]);
    expect((await importFile(w, TAKEN)).said).toEqual(["1 withdrawal and 1 card fee added"]);
    expect(shownOn(w.finance)).toEqual([lineShown(LINE, 5550), lineShown(FEE, 5106)]);
  });

  it("isn't added for a new shop payment of its day and amount", async () => {
    const w = await ready();
    const before = withdrawal("20.10.2026", 55500);
    await importFile(w, before);
    // It waits, as when the admin undid it.
    w.finance.tab("Cash").grid.pop();
    const { said } = await importFile(w, before, booking("20.10.2026", "EXAMPLE SHOP", -55500), ROUND);
    expect(said).toEqual(["1 withdrawal added"]);
    expect(shownOn(w.finance).map((r) => r[0])).toEqual(["30.10.2026"]);
  });

  it("isn't added by finishing an import that broke off either, whose preview says nothing of cash", async () => {
    const w = await ready();
    const batchUpdate = w.tool.batchUpdate.bind(w.tool);
    w.tool.batchUpdate = async () => {
      w.tool.batchUpdate = batchUpdate;
      throw new Error("socket hang up");
    };
    expect(await importFile(w, TAKEN)).toMatchObject({ done: { outcome: "failed" }, said: null });
    const shown = (await (await get(w.app, "/api/import/unfinished")).json()) as FinishPreview;
    if (shown.state !== "ready") throw new Error(shown.message);
    const res = await post(w.app, "/api/import/finish", { digest: shown.digest });
    const { done, said } = await ended(w, ((await res.json()) as { runId: string }).runId);
    expect([done, said]).toMatchObject([{ ...FINISHED, counts: { recorded: 1 } }, null]);
    expect(shownOn(w.finance)).toEqual([]);
    await isFinished(w);
  });

  it("has only a vendor rule's name in common with the bank: the new one of a machine no rule names is told so", async () => {
    const w = await ready();
    w.tool.tab("Vendors").grid.pop();
    const { all, said } = await importFile(w, TAKEN);
    // With no rule it has no Category, so it is no cash withdrawal for the app.
    expect(said).toBeNull();
    expect(JSON.stringify(all)).not.toMatch(/MUSTERSTADT/);
    expect(NO_RULE).toBe("Cash withdrawal");
  });
});

describe("a withdrawal the step leaves out", () => {
  const TYPED: Typed = { ...LINE, date: "18.10.2026", amount: 5106 };

  it("has an amount that isn't round, and no card fee in the file: it is named, and the others are added", async () => {
    const w = await ready();
    const { done, said } = await importFile(w, withdrawal("20.10.2026", 5550), ROUND);
    const unknown = CASH_LINES_SAY.feeUnknown("of 20.10.2026, €55.50");
    expect([done.outcome, said]).toEqual(["finished", [unknown, "1 withdrawal added", WAITS]]);
    expect(unknown).toBe(
      "The withdrawal of 20.10.2026, €55.50, wasn't added to the Cash tab, because the file doesn't say how much of it was the card fee.",
    );
    expect(shownOn(w.finance).map((r) => r[2])).toEqual(["€555.00"]);
    // Typed by hand to the cent, only its fee is open: the Cash page has no line to add for it.
    const typed = await ready([LINE]);
    expect((await importFile(typed, withdrawal("20.10.2026", 5550))).said).toEqual([
      CASH_LINES_SAY.feeUnknownOnTab("20.10.2026"),
    ]);
  });

  it("has a charge in the file that the app doesn't read, also in a round amount: how much was cash is asked", async () => {
    const abroad = { ...ROUND, bookingText: `${ROUND.bookingText} Entgelt Auslandseinsatz: 4,44 EUR` };
    const w = await ready();
    expect(await preview(w, abroad)).toMatchObject({
      cashLines: { withdrawals: [], fees: [], unknown: ["30.10.2026, €555.00"] },
    });
    expect((await importFile(w, abroad)).said).toEqual([CASH_LINES_SAY.feeUnknown("of 30.10.2026, €555.00"), WAITS]);
    expect(shownOn(w.finance)).toEqual([]);
    const { lines } = (await (await get(w.app, "/api/cash/withdrawals")).json()) as Extract<
      CashWaiting,
      { state: "ready" }
    >;
    expect(lines.map((l) => l.split)).toEqual([null]);
  });

  it("may be a line typed by hand, also one without a card fee well over €10.00: both are named", async () => {
    const w = await ready([BANK, TYPED]);
    const doubt = CASH_LINES_SAY.doubtful("of 20.10.2026, €55.50", "of 18.10.2026, €51.06");
    expect((await importFile(w, TAKEN, ROUND)).said).toEqual([doubt, "1 withdrawal added", WAITS]);
    expect(doubt).toBe(
      "The withdrawal of 20.10.2026, €55.50, wasn't added to the Cash tab, because the tab has one of 18.10.2026, €51.06, that may be the same.",
    );
    expect(shownOn(w.finance).map((r) => r[0])).toEqual([BANK.date, "18.10.2026", "30.10.2026"]);

    const large = await ready([{ ...LINE, date: "19.10.2026", amount: 20535 }]);
    expect((await importFile(large, withdrawal("20.10.2026", 22200, 1665))).said).toEqual([
      CASH_LINES_SAY.doubtful("of 20.10.2026, €222.00", "of 19.10.2026, €205.35"),
      WAITS,
    ]);
    expect(shownOn(large.finance)).toHaveLength(1);
  });

  it("is one the bank gives again in other words: its bank line may be a duplicate, and its cash isn't counted twice", async () => {
    const w = await ready();
    await importFile(w, TAKEN);
    const before = shownOn(w.finance);
    const reworded = { ...TAKEN, bookingText: TAKEN.bookingText.replace("Karte Nr.", "Kartennummer") };
    const shown = await preview(w, reworded, ROUND);
    expect(shown).toMatchObject({
      cashLines: { withdrawals: ["30.10.2026, €555.00"], unknown: [], duplicates: ["20.10.2026, €55.50"] },
    });
    const duplicate = CASH_LINES_SAY.duplicate("of 20.10.2026, €55.50");
    expect((await importFile(w, reworded, ROUND)).said).toEqual([duplicate, "1 withdrawal added", WAITS]);
    expect(shownOn(w.finance).map((r) => r[2])).toEqual([...before.map((r) => r[2]), "€555.00"]);
    // The Cash page doesn't select it by itself either.
    const { lines } = (await (await get(w.app, "/api/cash/withdrawals")).json()) as Extract<
      CashWaiting,
      { state: "ready" }
    >;
    expect(lines.map((l) => l.mayBe)).toEqual([{ is: "same", date: "20.10.2026", amount: "€55.50" }]);

    // Beside a line of its month that somebody typed, which the notes name too.
    const typed = await ready([LINE, FEE]);
    const row = { date: "20.09.2026", amount: "€55.50", category: "CASH WITHDRAW", vendor: ATM };
    typed.finance.tab(SEPTEMBER).grid.push(sheetRow(row));
    expect((await importFile(typed, withdrawal("20.09.2026", 5550, 444))).said).toEqual([
      CASH_LINES_SAY.duplicate("of 20.09.2026, €55.50"),
      WAITS,
    ]);
  });

  it("may have its card fee on the tab already: neither goes in, so the balance isn't wrong by the fee", async () => {
    const near: Typed = { ...FEE, date: "18.10.2026" };
    const w = await ready([BANK, near]);
    const doubt = CASH_LINES_SAY.doubtfulFee("of 20.10.2026, €55.50", "of 18.10.2026, €4.44");
    expect((await importFile(w, TAKEN)).said).toEqual([doubt, WAITS]);
    expect(shownOn(w.finance)).toHaveLength(2);

    const typed = await ready([LINE, near]);
    expect((await importFile(typed, TAKEN)).said).toEqual([
      CASH_LINES_SAY.doubtfulFeeOnTab("20.10.2026", "€4.44", "of 18.10.2026, €4.44"),
    ]);
  });

  it("is support's to add while the Cash page has no card for it", async () => {
    const kinds = { ...RUN_KINDS, "import-bank-file": importBankFile(cashLinesWith(false)) as RunKindDef };
    const { said } = await importFile(await ready([], kinds), withdrawal("20.10.2026", 5550));
    expect(said!.at(-1)).toBe(CASH_LINES_SAY.askSupport);
  });
});

describe("what the step can't do leaves the import finished, and says so", () => {
  it("no Cash tab", async () => {
    const w = await ready(null);
    const { done, said } = await importFile(w, TAKEN);
    expect(done).toMatchObject({ ...FINISHED, counts: { imported: 1 } });
    expect(said).toEqual([CASH_LINES_SAY.refused("The finance sheet for 2026 has no Cash tab. Tell support."), WAITS]);
    await isFinished(w);
  });

  it("a Cash line of that day whose amount can't be read", async () => {
    const w = await ready([{ ...LINE, amount: "55,5O", balance: "€55.50" }]);
    const { done, said } = await importFile(w, TAKEN);
    expect(done).toMatchObject(FINISHED);
    const why = "The amount of a line of 20.10.2026 on the Cash 2026 tab can't be read. Ask support to correct it.";
    expect(said).toEqual([CASH_LINES_SAY.refused(why), WAITS]);
    expect(shownOn(w.finance)).toHaveLength(1);
    await isFinished(w);
  });

  it("Google refusing the write: nothing of the error is told, and it can be reported", async () => {
    const w = await ready();
    refuseCash(w.finance);
    const { all, done, said } = await importFile(w, TAKEN);
    expect(done).toMatchObject({ ...FINISHED, counts: { imported: 1 } });
    expect(said).toEqual(["2 lines for cash withdrawals couldn't be added to the Cash tab.", WAITS]);
    const kept = problemOf(w);
    expect(kept).toMatchObject({ code: "google-no-access", run: { outcome: "finished", step: { n: 4, of: 4 } } });
    expect(stuckView(kept)).toMatchObject({
      title: "Import the bank file finished, but left something undone",
      kept: "What the run did is kept: the file in Drive, 1 row added, 1 row marked.",
      works: [],
      canStartAgain: false,
    });
    expect(JSON.stringify([all, w.served, kept])).not.toMatch(/EXAMPLE ATM|not allowed/);
    expect(w.served).toEqual([expect.stringMatching(/^Import the bank file: google-no-access \(problem /)]);
    expect(shownOn(w.finance)).toEqual([]);
    await isFinished(w);
  });

  it("Google refusing the lines' N/A: they are in, the run says what isn't, and the next import adds no second line", async () => {
    const w = await ready();
    const writeCells = w.finance.writeCells.bind(w.finance);
    const { sheetId } = w.finance.tab("Cash");
    w.finance.writeCells = async (id, writes) => {
      if (id === sheetId) throw Object.assign(new Error("EXAMPLE ATM: not allowed"), { status: 403 });
      return writeCells(id, writes);
    };
    const { all, done, said } = await importFile(w, TAKEN);
    expect(done).toMatchObject({ ...FINISHED, counts: { imported: 1, cashLines: 2 } });
    expect(said).toEqual([
      "1 withdrawal and 1 card fee added",
      expect.stringMatching(/^The lines for cash withdrawals are on the Cash tab, but some may not say N\/A/),
    ]);
    expect(problemOf(w)).toMatchObject({ code: "google-no-access", run: { outcome: "finished" } });
    expect(JSON.stringify([all, w.served])).not.toMatch(/EXAMPLE ATM|not allowed/);

    w.finance.writeCells = writeCells;
    expect((await importFile(w, TAKEN, ROUND)).said).toEqual(["1 withdrawal added"]);
    expect(shownOn(w.finance).map((r) => [r[2], r[6]])).toEqual([
      ["€55.50", ""],
      ["€4.44", ""],
      ["€555.00", "N/A"],
    ]);
  });

  it("a read that fails", async () => {
    const w = await ready();
    const readTabs = w.finance.readTabs.bind(w.finance);
    w.finance.readTabs = async (titles) => {
      if (lockRecord(w.fakes).step.includes(CASH_LINES_STEP)) throw new Error("socket hang up: EXAMPLE ATM");
      return readTabs(titles);
    };
    const { done, said } = await importFile(w, TAKEN);
    expect([done.outcome, said]).toEqual(["finished", [CASH_LINES_SAY.failed, WAITS]]);
    expect(problemOf(w)).toMatchObject({ code: "step-failed", source: "run" });
    expect(problemOf(w).raw).toBeUndefined();
    await isFinished(w);
  });

  it("a run lock lost while it reads: it writes nothing", async () => {
    const w = await ready();
    const readTabs = w.finance.readTabs.bind(w.finance);
    let isLost = false;
    w.finance.readTabs = async (titles) => {
      if (!isLost && lockRecord(w.fakes).step.includes(CASH_LINES_STEP)) {
        isLost = true;
        plantSupportRun(w.fakes);
        await w.fakes.clock.advance(61_000);
      }
      return readTabs(titles);
    };
    expect((await importFile(w, TAKEN)).said).toEqual([CASH_LINES_SAY.lockLost, WAITS]);
    expect(shownOn(w.finance)).toEqual([]);
  });

  it("a run lock lost once the import's own work is done: the import has finished, and the step says it added none", async () => {
    const w = await ready();
    const writeCells = w.finance.writeCells.bind(w.finance);
    w.finance.writeCells = async (...args) => {
      await writeCells(...args);
      plantSupportRun(w.fakes);
      await w.fakes.clock.advance(61_000);
    };
    const { done, said } = await importFile(w, TAKEN);
    expect(done).toMatchObject(FINISHED);
    expect(done.message).toMatch(/^Imported 1 row into October\./);
    expect(said).toEqual([CASH_LINES_SAY.lockLost, WAITS]);
    expect(shownOn(w.finance)).toEqual([]);
  });

  it("a Stop before it: the run has no word of the step, and its withdrawal isn't on the tab", async () => {
    const w = await ready();
    const [marking, goOn] = [gate(), gate()];
    const writeCells = w.finance.writeCells.bind(w.finance);
    w.finance.writeCells = async (...args) => {
      marking.open();
      await goOn.opened;
      return writeCells(...args);
    };
    const runId = await start(w, TAKEN);
    await marking.opened;
    expect((await post(w.app, `/api/runs/${runId}/stop`)).status).toBe(202);
    goOn.open();
    expect(await ended(w, runId)).toMatchObject({ done: { outcome: "stopped" }, said: null });
    expect(shownOn(w.finance)).toEqual([]);
  });
});

describe("with the Cash page's card connected too", () => {
  it("what the import leaves out waits there with its card fee from the file, and is added with one click and undone", async () => {
    const w = withRule(await world());
    w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
    await w.tool.addTab(LEDGER_TAB, record());
    await w.finance.addTab("Cash");
    const near: Typed = { ...LINE, date: "18.10.2026", amount: 5106 };
    for (const line of [BANK, near]) await typeLineOn(w.finance, line);
    const waiting = async () => {
      const shown = (await (await get(w.app, "/api/cash/withdrawals")).json()) as CashWaiting;
      if (shown.state !== "ready") throw new Error(JSON.stringify(shown));
      return shown;
    };
    expect((await waiting()).lines).toEqual([]);
    const { said } = await importFile(w, TAKEN, withdrawal("29.10.2026", 6660), ROUND);
    expect(said!.slice(-2)).toEqual(["1 withdrawal added", WAITS]);

    // The import kept its file, so the card knows the fee of the first, and that the other's isn't in it.
    const { lines, digest, balances } = await waiting();
    expect(lines.map((l) => [l.date, l.split?.fee ?? null, l.mayBe?.date ?? null])).toEqual([
      ["20.10.2026", "€4.44", "18.10.2026"],
      ["29.10.2026", null, null],
    ]);
    const before = shownOn(w.finance);
    const chosen = [{ id: lines[0]!.id }, { id: lines[1]!.id, cashCents: 6105 }];
    const res = await post(w.app, "/api/cash/withdrawals", { digest, lines: chosen });
    const added = (await res.json()) as CashAdded;
    expect([res.status, added]).toMatchObject([200, { withdrawals: 2, fees: 2 }]);
    expect((await waiting()).balances[0]!.cents).toBe(balances[0]!.cents! + 5106 + 6105);
    expect(shownOn(w.finance)).toHaveLength(before.length + 4);

    const undo = `/api/undo/changes/${added.change}`;
    const { digest: again } = (await (await get(w.app, undo)).json()) as UndoPreview;
    expect((await post(w.app, undo, { digest: again })).status).toBe(200);
    expect(shownOn(w.finance)).toEqual(before);
    expect((await waiting()).lines).toHaveLength(2);
  });
});

describe("undo of what it added", () => {
  it("clears the lines, and is refused while a later line counts from them", async () => {
    const w = await ready([BANK]);
    await importFile(w, TAKEN);
    const { changes } = await readLog(w.fakes, w.toolFolder);
    const { id } = [...changes.values()].find((c) => c.why === "Cash withdrawals from the bank")!;
    const path = `/api/undo/changes/${id}`;
    const look = async () => (await (await get(w.app, path)).json()) as UndoPreview;

    await typeLineOn(w.finance, KIOSK);
    const kept = await look();
    expect([kept.confirm, kept.undo]).toEqual([null, []]);
    expect(JSON.stringify(kept.kept)).toContain("Example Kiosk, 21.10.2026, €8.88");
    expect(shownOn(w.finance)).toHaveLength(4);

    w.finance.tab("Cash").grid.pop();
    expect((await post(w.app, path, { digest: (await look()).digest })).status).toBe(200);
    expect(shownOn(w.finance)).toEqual([lineShown(BANK, 10000)]);
  });
});

describe("the preview", () => {
  it("says how many withdrawals and which fees the file has", async () => {
    const w = await ready([]);
    const file = [SHOP, TAKEN, ROUND, withdrawal("29.10.2026", 6660)];
    const cashLines = {
      withdrawals: ["20.10.2026, €55.50", "30.10.2026, €555.00"],
      fees: ["€4.44"],
      unknown: ["29.10.2026, €66.60"],
      duplicates: [],
    };
    expect(await preview(w, ...file)).toMatchObject({ state: "ready", cashLines });
    expect(await preview(w, SHOP)).toMatchObject({
      cashLines: { withdrawals: [], fees: [], unknown: [], duplicates: [] },
    });
    // Also one that comes back with a refusal.
    const body = form(csv(TAKEN));
    body.set("digest", "another");
    const refused = (await (await send(w, "/api/import", body)).json()) as { preview: ImportPreview };
    expect(refused.preview).toMatchObject({
      cashLines: { withdrawals: ["20.10.2026, €55.50"], fees: ["€4.44"], unknown: [], duplicates: [] },
    });
  });
});

// The planner holds these back. An import without it, or one that goes by another rule, fails here.
describe("the import never adds cash without a word", () => {
  const isAsItWas = async (lines: readonly Typed[], ...bookings: CsvBooking[]) => {
    const w = await ready(lines);
    const before = shownOn(w.finance);
    expect((await importFile(w, ...bookings)).done).toMatchObject(FINISHED);
    expect(shownOn(w.finance)).toEqual(before);
  };

  it("a second time, when it was typed a day off, without its card fee, or both", async () => {
    await isAsItWas([{ ...LINE, date: "19.10.2026" }], TAKEN);
    await isAsItWas([{ ...LINE, amount: 5106 }], TAKEN);
    await isAsItWas([{ ...LINE, date: "19.10.2026", amount: 20535 }], withdrawal("20.10.2026", 22200, 1665));
    // A line that landed without the rest of it is the withdrawal's own.
    await isAsItWas(
      [
        { ...LINE, receipt: "" },
        { ...FEE, receipt: "" },
      ],
      TAKEN,
    );
  });

  it("with a card fee nobody knows left out", async () => {
    await isAsItWas([BANK], withdrawal("20.10.2026", 5550));
  });

  it("that an earlier import brought in", async () => {
    const w = await ready([BANK]);
    const older = { date: "10.09.2026", amount: "€555.00", category: "CASH WITHDRAW", vendor: ATM };
    w.finance.tab(SEPTEMBER).grid.push(sheetRow(older));
    await importFile(w, SHOP, TAKEN);
    expect(shownOn(w.finance).map((r) => r[0])).not.toContain("10.09.2026");
  });
});

describe("what reaches it", () => {
  // It adds lines to the Cash tab: a one-way door, open to an import the admin started, for its own rows alone.
  it("is the app's bank import: no other run, route, tool or script can add by it", () => {
    const APP = "src/app/server";
    const [STEP, IMPORT] = [`${APP}/import-cash-lines.ts`, `${APP}/import-run.ts`];
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    for (const f of [STEP, IMPORT]) expect(files).toContain(f);
    const edges = [...fileEdges("src").edges, ...fileEdges("scripts").edges];
    expect(edges.filter((e) => e.to === STEP).map((e) => e.from)).toEqual([IMPORT]);
    // The card is a single action, which loads the runs, and the import's run loads this.
    expect(edges.filter((e) => e.from === STEP && /cash-(?:card|waiting)\.ts$/.test(e.to))).toEqual([]);
    const naming = (names: RegExp) => files.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(naming(/\/import-cash-lines["'`]|\bcashLinesWith\b/)).toEqual([STEP, IMPORT]);
    expect(naming(/\bimportBankFile\(/)).toEqual([IMPORT]);
  });
});
