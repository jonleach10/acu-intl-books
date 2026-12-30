// A Cash line is logged before it is written. When it never landed, or nobody knows, a person may type the very same line, and
// undo must never clear that one. Google refuses writes here, the app dies at one point for good, and somebody types in the
// same moment. On the fakes, through the write path and the log. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import type { Ports } from "../src/shared/ports";
import { LANDED_DIFFERENTLY } from "../src/shared/write-path/run";
import type { CashAsk } from "../src/tools/receipts-inbox/cash";
import { settle } from "./helpers/by-hand-world";
import {
  addLines,
  BANK,
  type CashWorld,
  cashWorld,
  fileCash,
  filedCash,
  gridOf,
  lineShown,
  madeAsk,
  scanAsk,
  shown,
  type Typed,
  typeLine,
  undoCash,
  withdrawal,
} from "./helpers/cash-world";
import { addScan, isInInbox, logOf } from "./helpers/file-step-world";

const PAID: Typed = { kind: "payment", date: "20.10.2026", vendor: "Musterstadt Kiosk", amount: 2222 };
const TAKEN: Typed = { ...BANK, date: "20.10.2026", amount: 5550 };
const FEE: Typed = { kind: "fee", date: "20.10.2026", vendor: BANK.vendor, amount: 444 };
const NOT_NEEDED = "N/A";
const UNSURE =
  "The app stopped before it knew whether this line went on the Cash 2026 tab: Ask support to look at it, and to clear it if it's there twice";
const HALF_UNDONE =
  "An undo stopped before it knew whether this line was cleared from the Cash 2026 tab: Ask support to look at it, and to clear it if it shouldn't be there";

/** One way to add lines: `add` does it, on ports that may fail, and `typed` is what a person would type for them. */
interface Way {
  what: string;
  typed: Typed[];
  start: () => Promise<{ w: CashWorld; add: (ports?: Ports) => Promise<unknown>; isBack: () => boolean }>;
}

const clicked = (w: CashWorld, ask: CashAsk) => (ports?: Ports) =>
  fileCash(w, ask, ports === undefined ? {} : { ports });
const folderOf = (w: CashWorld, name: string): string | undefined => {
  const file = w.drive.files.find((f) => f.name.startsWith(name));
  return w.drive.folders.find((f) => f.id === file?.folderId)?.name;
};

const WAYS: Way[] = [
  {
    what: "a scan",
    typed: [PAID],
    start: async () => {
      const w = await cashWorld([BANK]);
      const scan = addScan(w, "Scan 0001", { vendor: PAID.vendor, amount: "€22.22", date: PAID.date });
      await settle(w);
      return { w, add: clicked(w, scanAsk(scan, PAID)), isBack: () => isInInbox(w, scan) };
    },
  },
  {
    what: "a record",
    typed: [PAID],
    start: async () => {
      const w = await cashWorld([BANK]);
      const isBack = () => [undefined, "Duplicates"].includes(folderOf(w, PAID.vendor));
      return { w, add: clicked(w, madeAsk(PAID)), isBack };
    },
  },
  {
    what: "a withdrawal with its card fee",
    typed: [TAKEN, FEE],
    start: async () => {
      const w = await cashWorld([BANK]);
      const add = (ports?: Ports) => addLines(w, [withdrawal(TAKEN.date, 5550)], { fees: { 5550: 444 }, ports });
      return { w, add, isBack: () => true };
    },
  },
];

/** The app dies for good at the finance sheet's first call of this name, before Google does it or right after. */
function dyingAt(w: CashWorld, call: "batchUpdate" | "writeCells", when: "before" | "after"): Ports {
  let isDead = false;
  const alive = (): void => {
    if (isDead) throw new Error("The app is gone");
  };
  const on = <T extends object>(of: T, isFinance: boolean): T =>
    new Proxy(of, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          alive();
          const isIt = isFinance && key === call;
          if (isIt && when === "before") isDead = true;
          alive();
          const answer = structuredClone(await (value as (...a: unknown[]) => unknown).apply(target, args));
          if (isIt) isDead = true;
          alive();
          return answer;
        };
      },
    });
  const finance = new Set(w.sheetsOf.map((y) => y.sheet.id));
  return {
    ...w.ports,
    openDrive: async () => on(w.drive, false),
    openSheets: async (target) => on(w.ports.sheet(target.id), finance.has(target.id)),
  };
}

const changesOf = async (w: CashWorld) => [...(await logOf(w)).changes.values()];
const typeAll = async (w: CashWorld, lines: readonly Typed[], receipt = ""): Promise<string[][]> => {
  for (const line of lines) await typeLine(w, { ...line, receipt });
  return shown(w);
};
const refused = (status: number) => Object.assign(new Error("Google says no"), { status });

describe.each(WAYS)("$what", ({ typed, start }) => {
  it.each([400, 500])("that Google refused (%i): the same line, typed by a person, stays", async (status) => {
    const { w, add, isBack } = await start();
    w.sheets.throwOnBatch = refused(status);
    expect(await add()).not.toMatchObject({ is: "done" });
    w.sheets.throwOnBatch = null;
    const [change] = await changesOf(w);
    const missing = change!.rows.filter((r) => r.why === LANDED_DIFFERENTLY);
    expect(missing.length).toBeGreaterThan(4);
    expect(new Set(missing.map((r) => r.newExact))).toEqual(new Set(["empty"]));

    for (const receipt of ["", NOT_NEEDED]) {
      const all = await typeAll(w, typed, receipt);
      await undoCash(w, change!.id);
      expect([shown(w), isBack()]).toEqual([all, true]);
      gridOf(w).splice(1);
    }
  });

  it("logged when the app died, and never written: undone as nothing, but kept once a person typed it", async () => {
    const lost = await start();
    await lost.add(dyingAt(lost.w, "batchUpdate", "before")).catch(() => null);
    const [change] = await changesOf(lost.w);
    expect(change!.rows.some((r) => r.why === LANDED_DIFFERENTLY)).toBe(false);
    expect(await undoCash(lost.w, change!.id)).toBeNull();
    expect([shown(lost.w), lost.isBack()]).toEqual([[lineShown(BANK, 10000)], true]);

    const { w, add } = await start();
    await add(dyingAt(w, "batchUpdate", "before")).catch(() => null);
    const all = await typeAll(w, typed, NOT_NEEDED);
    expect(await undoCash(w, (await changesOf(w))[0]!.id)).toBe(UNSURE);
    expect(shown(w)).toEqual(all);
  });

  it.each(["batchUpdate", "writeCells"] as const)(
    "written when the app died, at its %s: it's kept, asking again adds no second line, and that is undone",
    async (call) => {
      const { w, add } = await start();
      const [when, isKnown] = call === "batchUpdate" ? (["after", false] as const) : (["before", true] as const);
      await add(dyingAt(w, call, when)).catch(() => null);
      const lines = shown(w).map((l) => l.slice(0, 6));
      expect(lines).toHaveLength(1 + typed.length);
      expect(shown(w).map((l) => l[6])).toEqual(Array(1 + typed.length).fill(""));
      const [change] = await changesOf(w);
      if (!isKnown) {
        expect(await undoCash(w, change!.id)).toBe(UNSURE);
        await add();
        expect(shown(w).map((l) => l.slice(0, 6))).toEqual(lines);
        const [, again] = (await changesOf(w)).filter((c) => c.rows.some((r) => r.where === "Finance sheet"));
        if (again !== undefined) expect(await undoCash(w, again.id)).toBeNull();
        expect(shown(w).map((l) => l.slice(0, 6))).toEqual(lines);
        return;
      }
      // Its receipt was logged, which it is only once the line is in.
      expect(await undoCash(w, change!.id)).toBeNull();
      expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
    },
  );
});

describe("an undo that cleared a new line and died before it could say so", () => {
  it("keeps the same line that a person typed since, with N/A or without", async () => {
    for (const receipt of [NOT_NEEDED, ""]) {
      const w = await cashWorld([BANK]);
      const added = await addLines(w, [withdrawal(TAKEN.date, 5550)]);
      const { change } = added as { change: string };
      await undoCash(w, change, undefined, dyingAt(w, "writeCells", "after")).catch(() => null);
      expect(shown(w)).toHaveLength(1);
      const all = await typeAll(w, [TAKEN], receipt);
      const why = await undoCash(w, change);
      expect(why).toBe(receipt === "" ? "Changed by hand in the sheet since the run" : HALF_UNDONE);
      expect(shown(w)).toEqual(all);
    }
  });

  it("keeps it too when the change's own chip had never landed", async () => {
    const w = await cashWorld([BANK]);
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = () => Promise.reject(refused(500));
    const { filed } = await fileCash(w, madeAsk(PAID));
    w.sheets.writeCells = write;
    const { change } = filed as { change: string };
    await undoCash(w, change, undefined, dyingAt(w, "writeCells", "after")).catch(() => null);
    expect(shown(w)).toHaveLength(1);
    const all = await typeAll(w, [PAID]);
    expect(await undoCash(w, change)).toBe(HALF_UNDONE);
    expect(shown(w)).toEqual(all);
  });
});

it("a line that never landed doesn't keep an equal one from before from being undone", async () => {
  const w = await cashWorld([BANK]);
  const first = await addLines(w, [withdrawal(TAKEN.date, 5550)]);
  w.sheets.throwOnBatch = refused(500);
  await addLines(w, [withdrawal(TAKEN.date, 5550), withdrawal(TAKEN.date, 5550)]);
  w.sheets.throwOnBatch = null;
  expect(await undoCash(w, (first as { change: string }).change)).toBeNull();
  expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
});

describe("somebody who types in the same row at the very moment", () => {
  /** The write lands, and theirs right after it: the tab shows what they typed. */
  const typing = (w: CashWorld, col: number, text: string) => {
    const batch = w.sheets.batchUpdate.bind(w.sheets);
    w.sheets.batchUpdate = async (requests) => {
      await batch(requests);
      gridOf(w)[1]![col] = cell(text);
    };
  };
  const SAYS = expect.stringContaining("Somebody changed the Cash tab at the same moment") as string;

  it.each([
    ["the vendor", 1, "Example Florist"],
    ["the Category", 3, "Groceries"],
    ["the balance", 5, "€1.11"],
  ])(
    "%s of a cash receipt's line: it isn't filed, it says so, and nothing of theirs is cleared",
    async (_, col, text) => {
      const w = await cashWorld([BANK]);
      typing(w, col, text);
      const { filed } = await fileCash(w, madeAsk(PAID, { category: "Travel" }));
      expect(filed).toMatchObject({ is: "part", left: [SAYS] });
      const now = shown(w);
      expect(now[1]![col]).toBe(text);
      expect(await undoCash(w, (filed as { change: string }).change)).toBe(UNSURE);
      expect(shown(w)).toEqual(now);
    },
  );

  it("a withdrawal's line: it isn't counted as added, and it says so", async () => {
    const w = await cashWorld([BANK]);
    typing(w, 1, "Example Florist");
    expect(await addLines(w, [withdrawal(TAKEN.date, 5550)])).toMatchObject({ is: "part", added: 0, left: [SAYS] });
    expect(shown(w)[1]![6]).toBe("");
  });

  it("the receipt itself: no link is written over what they typed, and it isn't filed", async () => {
    const w = await cashWorld([BANK]);
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = async (sheetId, writes) => {
      await write(sheetId, writes);
      gridOf(w)[1]![6] = cell("Paper");
    };
    const { filed } = await fileCash(w, madeAsk(PAID));
    expect(filed).toMatchObject({ is: "part", left: ["The receipt isn't on that line.", expect.any(String)] });
    expect(shown(w)[1]![6]).toBe("Paper");
  });
});

it("withdrawals whose N/A Google refused are in, are told, aren't added again, and are undone whole", async () => {
  const w = await cashWorld([BANK]);
  const write = w.sheets.writeCells.bind(w.sheets);
  w.sheets.writeCells = () => Promise.reject(refused(400));
  const added = await addLines(w, [withdrawal(TAKEN.date, 5550)], { fees: { 5550: 444 } });
  w.sheets.writeCells = write;
  expect(added).toMatchObject({ is: "done", added: 2, missed: expect.stringContaining("may not say N/A") });
  expect(shown(w).map((l) => l[6])).toEqual(["", "", ""]);
  expect(await addLines(w, [withdrawal(TAKEN.date, 5550)], { fees: { 5550: 444 } })).toMatchObject({ added: 0 });
  expect(await undoCash(w, (added as { change: string }).change)).toBeNull();
  expect(shown(w)).toEqual([lineShown(BANK, 10000)]);
});

it("a filing on a line that the app had left without a receipt undoes to that line", async () => {
  const w = await cashWorld([BANK]);
  await fileCash(w, madeAsk(PAID), { ports: dyingAt(w, "batchUpdate", "after") }).catch(() => null);
  const record = madeAsk(PAID, { document: { is: "made", pdf: Buffer.from("Another"), record: "cash-payment" } });
  const again = await filedCash(w, record);
  expect(shown(w)).toEqual([lineShown(BANK, 10000), lineShown(PAID, 7778, "receipt")]);
  expect(await undoCash(w, again)).toBeNull();
  expect(shown(w)).toEqual([lineShown(BANK, 10000), lineShown(PAID, 7778)]);
});
