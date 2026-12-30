// The admin's own filings fit the app's single action as it is (single-action.ts), and its undo takes one back: what the
// route rests on, without the route, which app-file-receipt.test.ts tests. On the app's own wiring over the fakes. Synthetic
// data only.

import { describe, expect, it } from "vitest";
import { singleAction } from "../src/app/server/single-action";
import { checkUndo, undoNow } from "../src/app/server/undo";
import type { ReadWork } from "../src/app/server/work-ports";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { GivenIds } from "../src/shared/given-ids";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import {
  type Ask,
  checkByHand,
  type Worked,
  writeByHand,
  type WrittenByHand,
} from "../src/tools/receipts-inbox/by-hand";
import {
  atLook,
  buildApp,
  demoFakes,
  FINANCE,
  lockRecord,
  plantSupportRun,
  PROGRAM,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { type HandWorld, itemsNow, lineAt, onOf, openItem, planNow, settle } from "./helpers/by-hand-world";
import { addScan, bankLine, chips, isInInbox, OCTOBER } from "./helpers/file-step-world";

const UNSURE = 3;

async function app() {
  const on = demoFakes(new Date("2026-11-14T14:20:05.000Z"));
  const { fakes } = on;
  const sheets = fakes.sheet(FINANCE);
  await sheets.addMonth(OCTOBER, [bankLine(["06.10.2026", "Example Bakery", "€13.40"])]);
  await sheets.addTab("Cash", [headerRow()]);
  await fakes.sheet(TOOL).addTab(ITEMS_TAB, [headerRow([...ITEM_COLUMNS])]);
  fakes.drive.addPath(receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2026));
  const target = (id: string) => ({ id, isProduction: false, label: "the test copy" });
  const w: HandWorld = {
    ports: fakes,
    finance: target(FINANCE),
    tool: target(TOOL),
    aliases: parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
    program: PROGRAM,
    drive: fakes.drive,
    sheets,
    year: 2026,
    stored: new Map(),
    confirmed: new Map(),
    runs: 0,
    sheetsOf: [{ year: 2026, sheet: target(FINANCE) }],
    says: {},
    folders: new GivenIds(),
  };
  const scan = addScan(w, "Scan 0001");
  openItem(w, UNSURE, scan);
  await settle(w);
  const built = buildApp({ on });
  const onThe = (work: Pick<ReadWork, "ports" | "program" | "targets">) => ({
    ...onOf(w, work.ports),
    program: work.program,
    tool: work.targets.tool,
  });
  /** As the route does: the check refuses with the plan as it stands, and the write gets the overwrite the app made. */
  const click = (ask: Ask, mark: string) =>
    singleAction<Worked, WrittenByHand>(built.ctx, {
      why: "The admin decided about a receipt",
      click: "Filing a receipt",
      check: async (work) => {
        // The app compares the items' cells with the read of their tab that the check goes by, and reads it no second time.
        const openSheets: typeof work.ports.openSheets = async (target) => {
          const sheets = await work.ports.openSheets(target);
          if (target.id !== work.targets.tool.id) return sheets;
          return new Proxy(sheets, {
            get: (of, key) =>
              key === "readCells"
                ? (tab: string) => work.look("Tool spreadsheet", tab)
                : (Reflect.get(of, key) as unknown),
          });
        };
        const checked = await checkByHand({ ...work.ports, openSheets }, onThe(work), ask, mark);
        if (checked.ok) return { go: checked.go, seen: checked.seen };
        return { refuse: { status: checked.changed ? 409 : 422, body: { error: checked.why, plan: checked.plan } } };
      },
      write: ({ ports, program, targets, overwrite, person }, go) =>
        writeByHand(ports, onThe({ ports, program, targets }), go, {
          person,
          overwrite,
          mergePdfs: fakes.mergePdfs,
          folders: w.folders,
          whileLocked: async (make) => ({ made: await make() }),
        }),
    });
  const ask: Ask = { do: "file", scan, line: lineAt(w, OCTOBER, 2) };
  const plan = await planNow(w, ask);
  return { ...built, w, scan, ask, mark: plan.ok ? plan.mark : "", click };
}

describe("a filing as a single action", () => {
  it("files, closes the item, and is undone whole by the app's undo", async () => {
    const { w, scan, ask, mark, click, ctx, fakes, toolFolder, served } = await app();
    const done = await click(ask, mark);
    expect(done).toMatchObject({ status: 200, refused: [], value: { is: "done" } });
    expect([chips(w).length, isInInbox(w, scan), itemsNow(w)]).toEqual([1, false, [[UNSURE, "closed", scan]]]);
    const { runs, changes } = await readLog(fakes, toolFolder);
    expect(runs.map((r) => r.kind)).toEqual(["single action"]);
    expect(lockRecord(fakes).run).toBe("");

    const [change] = [...changes.keys()];
    const target = { of: "change", id: change! } as const;
    let digest = "";
    const undo = () =>
      singleAction(ctx, {
        why: "Undo",
        click: "Undoing a change",
        check: (work) => checkUndo(work, target, digest),
        write: (work, planned) => undoNow(work, planned),
      });
    const preview = await undo();
    digest = (preview as unknown as { body: { preview: { digest: string } } }).body.preview.digest;
    expect(await undo()).toMatchObject({ status: 200, value: { missed: [], kept: [] } });
    expect([chips(w), isInInbox(w, scan), itemsNow(w)]).toEqual([[], true, [[UNSURE, "open", scan]]]);
    expect(served).toEqual([]);
  });

  // Two more than the route's, which hands over what its check has read (`looked`): the line's tab, and the list of tabs that
  // the finance sheets as one find it by.
  it("costs 21 reads of a spreadsheet, the app's own looks around it included", async () => {
    const { ask, mark, click, fakes } = await app();
    let reads = 0;
    const open = fakes.openSheets;
    fakes.openSheets = async (target) =>
      new Proxy(await open(target), {
        get(sheet, key) {
          const value = Reflect.get(sheet, key) as unknown;
          if (typeof value !== "function" || !/^(list|read|contents|overview)/.test(String(key))) return value;
          return (...args: unknown[]) => (reads++, (value as (...a: unknown[]) => unknown).apply(sheet, args));
        },
      });
    expect(await click(ask, mark)).toMatchObject({ status: 200, value: { is: "done" } });
    expect(reads).toBe(21);
  });

  it("two clicks at once file once", async () => {
    const { w, ask, mark, click, fakes, toolFolder } = await app();
    const answers = await Promise.all([click(ask, mark), click(ask, mark)]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(chips(w)).toHaveLength(1);
    expect((await readLog(fakes, toolFolder)).changes.size).toBe(1);
  });

  it("is refused while a run is going, and when the line changed since, before the check or after it", async () => {
    const held = await app();
    plantSupportRun(held.fakes);
    expect(await held.click(held.ask, held.mark)).toMatchObject({ status: 409 });

    for (const when of ["before", "after"] as const) {
      const { w, scan, ask, mark, click, fakes, toolFolder } = await app();
      const change = () => void (w.sheets.tab(OCTOBER).grid[1]![1] = cell("Example Garage"));
      if (when === "before") change();
      else atLook(fakes, 2, change);
      const answer = await click(ask, mark);
      if (when === "before") expect(answer).toMatchObject({ status: 409, body: { plan: { ok: true } } });
      else expect(answer).toMatchObject({ status: 200, value: { is: "refused", plan: { ok: true } } });
      expect([chips(w), isInInbox(w, scan)]).toEqual([[], true]);
      expect((await readLog(fakes, toolFolder)).changes.size).toBe(0);
    }
  });
});
