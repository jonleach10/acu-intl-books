// The Cash tab's writer on the file step's small program: the open finance sheets as one, lines a person typed with the
// formulas a Cash tab has, and clicks and undos as the app's own code makes them. Synthetic data only.

import { FakeSheets } from "../../src/sandbox/fakes/sheets";
import { receiptsInboxPath, resolveDriveTarget, type SpreadsheetTarget } from "../../src/shared/config";
import type { BankWithdrawalRow } from "../../src/shared/cash-book/allocate";
import { parseDate } from "../../src/shared/dates";
import { type FinanceSheetsTarget, joiningPorts } from "../../src/shared/finance-sheets/open";
import { formatMoney } from "../../src/shared/money";
import type { Ports } from "../../src/shared/ports";
import { isCellEmpty } from "../../src/shared/sheet-cells";
import { UndoWriter } from "../../src/shared/undo/carry-out";
import { keptWords } from "../../src/shared/undo/words";
import { adminOverwrite } from "../../src/shared/write-path/admin-overwrite";
import { withLog } from "../../src/shared/write-path/run";
import {
  type AddedLines,
  addCashLines,
  type CashAsk,
  type CashChoice,
  type CashOn,
  type CashPlan,
  checkCash,
  checkCashLines,
  type CheckedCash,
  type FiledOnCash,
  fileOnCashTab,
  planCash,
} from "../../src/tools/receipts-inbox/cash";
import { type HandWorld, handWorld, onOf } from "./by-hand-world";
import { logOf, plannedUndo } from "./file-step-world";
import { DEMO_PERSON, demoContext } from "./log-rows";

export const NEXT = "demo-2027";

/** A line as a person types it. The amount is in cents, or a text that is no amount. */
export interface Typed {
  kind: "withdrawal" | "payment" | "fee";
  date: string;
  vendor: string;
  amount: number | string;
  details?: string;
  category?: string;
  receipt?: string;
  /** What is typed for the balance, in place of the formula. */
  balance?: string;
}

export const BANK: Typed = { kind: "withdrawal", date: "01.10.2026", vendor: "Example Bank", amount: 10000 };
export const KIOSK: Typed = { kind: "payment", date: "12.10.2026", vendor: "Example Kiosk", amount: 840 };

export interface CashWorld extends HandWorld {
  view: FinanceSheetsTarget;
}

const joined = (ports: Ports, w: Pick<HandWorld, "program" | "sheetsOf">): Ports =>
  joiningPorts(ports, w.program, { production: false, proved: new Set(w.sheetsOf.map((y) => y.sheet.id)) });

/** The program with these lines on 2026's Cash tab; with `next`, it is January, and 2027's sheet is open too and has those. */
export async function cashWorld(lines: readonly Typed[], next?: readonly Typed[]): Promise<CashWorld> {
  const hand = await handWorld([]);
  hand.sheets.tab("Cash").grid.length = 0;
  if (next !== undefined) {
    const sheet: SpreadsheetTarget = { id: NEXT, isProduction: false, label: "the test copy" };
    await hand.ports.sheet(NEXT).addMonth("(1) January 2027");
    await hand.ports.sheet(NEXT).addTab("Cash");
    hand.drive.addPath(receiptsInboxPath(hand.program, resolveDriveTarget(hand.program, {}), 2027));
    hand.sheetsOf.push({ year: 2027, sheet });
    hand.year = 2027;
    hand.ports.now = () => new Date("2027-01-20T09:00:00.000Z");
  }
  const view: FinanceSheetsTarget = {
    id: "the open finance sheets",
    isProduction: false,
    label: "the open finance sheets",
    sheets: hand.sheetsOf.map(({ year, sheet: target }) => ({ year, target })),
  };
  const w: CashWorld = {
    ...hand,
    ports: joined(hand.ports, hand) as HandWorld["ports"],
    joined: (ports) => ports.openSheets(view),
    view,
  };
  for (const line of lines) await typeLine(w, line);
  for (const line of next ?? []) await typeLine(w, line, 2027);
  return w;
}

const sheetOf = (w: CashWorld, year: number): FakeSheets =>
  w.ports.sheet(w.sheetsOf.find((y) => y.year === year)!.sheet.id);

/** The Cash tab's live grid. */
export const gridOf = (w: CashWorld, year = 2026) => sheetOf(w, year).tab("Cash").grid;

/** Types a line under the last one, as a person does, with the formula a Cash tab has. */
export const typeLine = (w: CashWorld, line: Typed, year = 2026): Promise<void> => typeLineOn(sheetOf(w, year), line);

export async function typeLineOn(sheets: FakeSheets, line: Typed): Promise<void> {
  const { sheetId, grid } = sheets.tab("Cash");
  const row = grid.findLastIndex((r) => r.some((c) => !isCellEmpty(c))) + 1;
  const sign = line.kind === "withdrawal" ? "+" : "-";
  const category = line.category ?? (line.kind === "withdrawal" ? "CASH WITHDRAW" : "");
  const details = line.details ?? { withdrawal: "", payment: "CASH PAYMENT", fee: "CARD FEE" }[line.kind];
  const texts = [line.date, line.vendor, null, category, details, null, line.receipt ?? ""];
  const formula = row === 0 ? "=C1" : `=F${row}${sign}C${row + 1}`;
  await sheets.batchUpdate([
    ...texts.flatMap((text, col) => (text === null || text === "" ? [] : [put(col, { stringValue: text })])),
    typeof line.amount === "string"
      ? put(2, { stringValue: line.amount })
      : put(2, { numberValue: Number((line.amount / 100).toFixed(2)) }, true),
    line.balance === undefined
      ? put(5, { formulaValue: formula })
      : put(5, line.balance === "" ? {} : { stringValue: line.balance }),
  ]);

  function put(col: number, userEnteredValue: object, isMoney = false) {
    return {
      updateCells: {
        start: { sheetId, rowIndex: row, columnIndex: col },
        rows: [
          {
            values: [
              { userEnteredValue, ...(isMoney ? { userEnteredFormat: { numberFormat: { type: "CURRENCY" } } } : {}) },
            ],
          },
        ],
        fields: `userEnteredValue${isMoney ? ",userEnteredFormat.numberFormat" : ""}`,
      },
    };
  }
}

/** Each line of the tab as it shows, A to G, without the empty rows at the end. */
export const shown = (w: CashWorld, year = 2026): string[][] => shownOn(sheetOf(w, year));

export function shownOn(sheets: FakeSheets): string[][] {
  const rows = sheets
    .tab("Cash")
    .grid.map((r) =>
      Array.from({ length: 7 }, (_, col) =>
        (r[col]?.chipUris[0] ?? r[col]?.links[0]) ? "receipt" : (r[col]?.text ?? ""),
      ),
    );
  return rows.slice(0, rows.findLastIndex((r) => r.some((t) => t !== "")) + 1);
}

/** What a typed line shows, with its balance in cents. */
export const lineShown = (line: Typed, balance: number, receipt = line.receipt ?? ""): string[] => [
  line.date,
  line.vendor,
  typeof line.amount === "number" ? formatMoney(line.amount) : line.amount,
  line.category ?? (line.kind === "withdrawal" ? "CASH WITHDRAW" : ""),
  line.details ?? { withdrawal: "", payment: "CASH PAYMENT", fee: "CARD FEE" }[line.kind],
  formatMoney(balance),
  receipt,
];

export const cashOn = (w: CashWorld, ports: Pick<Ports, "openSheets" | "openDrive" | "now"> = w.ports): CashOn => ({
  ...onOf(w, ports),
  finance: w.view,
});

export const receiptOf = (line: Typed = KIOSK): CashAsk["receipt"] => ({
  vendor: line.vendor,
  amountCents: line.amount as number,
  date: parseDate(line.date),
});

export const scanAsk = (scan: string, line: Typed = KIOSK, over: Partial<CashAsk> = {}): CashAsk => ({
  document: { is: "scan", scan },
  receipt: receiptOf(line),
  category: null,
  ...over,
});

export const madeAsk = (line: Typed = KIOSK, over: Partial<CashAsk> = {}): CashAsk => ({
  document: { is: "made", pdf: Buffer.from(`A record of ${line.vendor}`), record: "cash-payment" },
  receipt: receiptOf(line),
  category: null,
  ...over,
});

export interface CashClick {
  plan: CashPlan;
  checked: CheckedCash | null;
  filed: FiledOnCash | null;
}

const byOf = (w: CashWorld, underLock: () => unknown) => ({
  person: DEMO_PERSON,
  folders: w.folders,
  whileLocked: async <T>(make: () => Promise<T>) => {
    if (w.isLocked) return { refused: "A run is going" };
    await underLock();
    return { made: await make() };
  },
});

const loggedOn = (w: CashWorld, ports: Ports, holdsLock: boolean) => {
  const run = `20261114-1720${String(w.runs++).padStart(2, "0")}-a1b2c3`;
  return withLog(ports, demoContext(w.tool, { run, via: "app", holdsLock, why: "A click" }));
};

/**
 * One click: it plans, confirms what the plan gives or what `choose` picks, checks and writes. `before` runs between the
 * plan and the check, `between` just before the write, and `underLock` once the write holds the run lock, before it makes the
 * month's folder; `ports` stand in for the program's.
 */
export async function fileCash(
  w: CashWorld,
  ask: CashAsk,
  {
    choose = (plan) => plan.outcome as CashChoice,
    before = () => {},
    between = () => {},
    underLock = () => {},
    ports,
  }: {
    choose?: (plan: Extract<CashPlan, { ok: true }>) => CashChoice;
    before?: () => unknown;
    between?: () => unknown;
    underLock?: () => unknown;
    ports?: Ports;
  } = {},
): Promise<CashClick> {
  const own = ports === undefined ? w.ports : joined(ports, w);
  const on = cashOn(w, own);
  const plan = await planCash(own, on, ask);
  if (!plan.ok) return { plan, checked: null, filed: null };
  await before();
  const checked = await checkCash(own, on, ask, { plan: plan.outcome, choice: choose(plan) });
  if (!checked.ok) return { plan, checked, filed: null };
  await between();
  const filed = await fileOnCashTab(loggedOn(w, own, false), on, checked.go, {
    ...byOf(w, underLock),
    overwrite: adminOverwrite(checked.seen),
  });
  return { plan, checked, filed };
}

/** Files it, and gives the Change. */
export async function filedCash(
  w: CashWorld,
  ask: CashAsk,
  over: Parameters<typeof fileCash>[2] = {},
): Promise<string> {
  const { plan, checked, filed } = await fileCash(w, ask, over);
  if (filed?.is !== "done") throw new Error(JSON.stringify(filed ?? checked ?? plan));
  if (filed.missed !== null) throw new Error(filed.missed);
  return filed.change;
}

export const withdrawal = (date: string, amountCents: number, vendor = "Example Bank"): BankWithdrawalRow => ({
  tab: "(10) October 2026",
  year: 2026,
  month: 10,
  row: 2,
  date: parseDate(date),
  amountCents,
  vendor,
});

/** The import's step, in a run: the lines the tabs lack, with these card fees by the withdrawal's amount. */
export async function addLines(
  w: CashWorld,
  withdrawals: readonly BankWithdrawalRow[],
  {
    fees = {},
    between = () => {},
    ports: over,
  }: { fees?: Record<number, number | null>; between?: () => unknown; ports?: Ports } = {},
): Promise<AddedLines | { is: "not checked"; why: string }> {
  const own = over === undefined ? w.ports : joined(over, w);
  const on = { ...cashOn(w, own), finance: w.view };
  const ask = { withdrawals, feeOf: ({ amountCents }: BankWithdrawalRow) => fees[amountCents] ?? 0 };
  const checked = await checkCashLines(own, on, ask);
  if (!checked.ok) return { is: "not checked", why: checked.why };
  await between();
  const ports = loggedOn(w, own, true);
  await ports.start();
  const added = await addCashLines(ports, on, checked.go, { overwrite: adminOverwrite(checked.seen) });
  await ports.finish("Done");
  return added;
}

/** The admin undoes a change as the app does: null once it is back whole, else why it is kept. */
export async function undoCash(
  w: CashWorld,
  changeId: string,
  between: () => unknown = () => {},
  /** Stand in for the program's, such as ones that fail. */
  over?: Ports,
): Promise<string | null> {
  const groups = await logOf(w);
  const change = groups.changes.get(changeId)!;
  const on = over === undefined ? w : { ...w, ports: joined(over, w) as CashWorld["ports"] };
  // Each undo is a run of its own in the log, one that broke off too.
  if (on !== w) w.runs++;
  const { ports, sheets, duplicatesFolder, reads, plan } = await plannedUndo(on, groups, [change]);
  const kept = plan.kept.find((k) => k.change.id === changeId);
  if (kept !== undefined) return keptWords(kept.reason, w.program);
  await between();
  const { labelNames } = reads;
  const writer = new UndoWriter({ ports, sheets }, plan, { duplicatesFolder, labelNames, overwrite: adminOverwrite });
  const result = await writer.undo(change, "Undone by the admin");
  if (result.kind === "kept") return "changed just before the undo";
  if (result.missed.length > 0) throw new Error(`Not all of it is back: ${JSON.stringify(result.missed)}`);
  await writer.noteBack();
  return null;
}
