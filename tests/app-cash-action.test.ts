// A cash receipt fits the app's single action as it is (single-action.ts), and the app's undo takes one back: what #65's route
// will rest on, without the route. On the app's own wiring over the fakes, with two years' sheets open. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { UndoPreview, UndoRefused } from "../src/app/api";
import { singleAction } from "../src/app/server/single-action";
import type { ReadWork } from "../src/app/server/work-ports";
import { headerRow } from "../src/sandbox/fakes/sheets";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { financeSheetsTarget } from "../src/shared/finance-sheets/open";
import { GivenIds } from "../src/shared/given-ids";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import {
  type CashChoice,
  type CashOn,
  checkCash,
  type FiledOnCash,
  fileOnCashTab,
  planCash,
  type WorkedCash,
} from "../src/tools/receipts-inbox/cash";
import { buildApp, demoFakes, FINANCE, get, post, PROGRAM, TOOL } from "./helpers/app-context";
import { type HandWorld, onOf, settle } from "./helpers/by-hand-world";
import { BANK, KIOSK, lineShown, scanAsk, type Typed, typeLineOn, shownOn } from "./helpers/cash-world";
import { addScan, isInInbox, OCTOBER } from "./helpers/file-step-world";
import { listSheets, placeTestCopies } from "./helpers/settings";

const NEXT = "demo-2027";
const OPENING: Typed = { ...BANK, date: "01.01.2027", category: "", details: "CASH CARRIED OVER", amount: 3000 };
const COFFEE: Typed = { ...KIOSK, date: "04.01.2027" };

/** The app on 20 January, with a line on each year's Cash tab and a receipt in January's inbox. */
async function app() {
  const on = demoFakes(new Date("2027-01-20T09:00:00.000Z"));
  const { fakes } = on;
  const [last, next] = [fakes.sheet(FINANCE), fakes.sheet(NEXT)];
  await last.addMonth(OCTOBER);
  await next.addMonth("(1) January 2027");
  for (const sheets of [last, next]) await sheets.addTab("Cash");
  await typeLineOn(last, BANK);
  await typeLineOn(next, OPENING);
  await fakes.sheet(TOOL).addTab(ITEMS_TAB, [headerRow([...ITEM_COLUMNS])]);
  for (const year of [2026, 2027])
    fakes.drive.addPath(receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), year));
  placeTestCopies(fakes.drive, PROGRAM, NEXT);
  await listSheets(fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
  const target = (id: string) => ({ id, isProduction: false, label: "the test copy" });
  const w: HandWorld = {
    ports: fakes,
    finance: target(FINANCE),
    tool: target(TOOL),
    aliases: parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
    program: PROGRAM,
    drive: fakes.drive,
    sheets: next,
    year: 2027,
    stored: new Map(),
    confirmed: new Map(),
    runs: 0,
    sheetsOf: [
      { year: 2026, sheet: target(FINANCE) },
      { year: 2027, sheet: target(NEXT) },
    ],
    says: {},
    folders: new GivenIds(),
  };
  const scan = addScan(w, "Scan 0001", { vendor: "Kiosk", amount: "€8.40", date: COFFEE.date });
  await settle(w);
  const built = buildApp({ on });
  const onThe = (work: Pick<ReadWork, "ports" | "program" | "targets">): CashOn => ({
    ...onOf(w, work.ports),
    program: work.program,
    tool: work.targets.tool,
    finance: financeSheetsTarget(work.program, { production: false }),
  });
  /** As the route will do it. */
  const click = (line: Typed) =>
    singleAction<WorkedCash, FiledOnCash>(built.ctx, {
      why: "The admin filed a cash receipt",
      click: "Filing a receipt",
      check: async (work) => {
        const ask = scanAsk(scan, line);
        const plan = await planCash(work.ports, onThe(work), ask);
        if (!plan.ok) return { refuse: { status: 422, body: { error: plan.why } } };
        const { outcome } = plan;
        const checked = await checkCash(work.ports, onThe(work), ask, { plan: outcome, choice: outcome as CashChoice });
        if (checked.ok) return { go: checked.go, seen: checked.seen };
        return { refuse: { status: 409, body: { error: checked.why } } };
      },
      write: ({ ports, program, targets, overwrite, person }, go) =>
        fileOnCashTab(ports, onThe({ ports, program, targets }), go, {
          person,
          overwrite,
          folders: w.folders,
          whileLocked: async (make) => ({ made: await make() }),
        }),
    });
  return { ...built, w, scan, click, last, next };
}

describe("a cash receipt as a single action", () => {
  it("goes on its own year's tab, and the app's undo takes it back, once no line counts from it", async () => {
    const { w, scan, click, last, next, app: hono, served } = await app();
    const done = await click(COFFEE);
    expect(done).toMatchObject({ status: 200, refused: [], value: { is: "done", missed: null } });
    expect(shownOn(last)).toEqual([lineShown(BANK, 10000)]);
    expect(shownOn(next)).toEqual([lineShown(OPENING, 3000), lineShown(COFFEE, 2160, "receipt")]);

    const undo = `/api/undo/changes/${(done as { value: { change: string } }).value.change}`;
    const { digest } = (await (await get(hono, undo)).json()) as UndoPreview;
    // A line below it, since the admin looked: the digest is another, and the answer says why.
    await typeLineOn(next, { ...COFFEE, vendor: "Example Florist", amount: 1250 });
    const kept = await post(hono, undo, { digest });
    expect(kept.status).toBe(409);
    expect(JSON.stringify((await kept.json()) as UndoRefused)).toContain("Example Florist, 04.01.2027, €12.50");
    expect(shownOn(next)).toHaveLength(3);

    next.tab("Cash").grid.pop();
    const { digest: again } = (await (await get(hono, undo)).json()) as UndoPreview;
    expect(again).toBe(digest);
    expect((await post(hono, undo, { digest })).status).toBe(200);
    expect(shownOn(next)).toEqual([lineShown(OPENING, 3000)]);
    expect(isInInbox(w, scan)).toBe(true);
    expect(served).toEqual([]);
  });

  it("is refused in words when its year has no open sheet", async () => {
    const { click } = await app();
    expect(await click({ ...KIOSK, date: "12.10.2025" })).toMatchObject({
      status: 422,
      body: { error: "No finance sheet is open for 2025, so nothing dated in 2025 can go on a Cash tab." },
    });
  });
});
