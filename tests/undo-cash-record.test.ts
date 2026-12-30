// Undo of a record of a cash payment whose line never landed, once the payment was filed again: the line that shows its words is
// the later filing's. On the fakes, through the write path and the log. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import {
  BANK,
  type CashWorld,
  cashWorld,
  fileCash,
  filedCash,
  gridOf,
  lineShown,
  madeAsk,
  shown,
  type Typed,
  undoCash,
} from "./helpers/cash-world";

const PAID: Typed = { kind: "payment", date: "20.10.2026", vendor: "Musterstadt Kiosk", amount: 2222 };
const BALANCE = 7778;

const recordOf = (content: string) => madeAsk(PAID, { document: made(content) });
const made = (content: string) => ({ is: "made" as const, pdf: Buffer.from(content), record: "cash-payment" as const });
const refusal = Object.assign(new Error("Google is down"), { status: 500 });

/** The record with this content, by the folder it is in now. */
function folderOf(w: CashWorld, change: number): string {
  const record = w.drive.files.filter((f) => f.name.startsWith(PAID.vendor))[change]!;
  return w.drive.folders.find((f) => f.id === record.folderId)!.name;
}

/** The first filing's line never landed, and the admin filed the payment again without undoing that. */
async function filedAgain() {
  const w = await cashWorld([BANK]);
  w.sheets.throwOnBatch = refusal;
  const { filed } = await fileCash(w, recordOf("The first record"));
  w.sheets.throwOnBatch = null;
  expect(filed).toMatchObject({ is: "part" });
  expect(shown(w)).toHaveLength(1);
  const second = await filedCash(w, recordOf("The second record"));
  const both = [lineShown(BANK, 10000), lineShown(PAID, BALANCE, "receipt")];
  expect(shown(w)).toEqual(both);
  return { w, first: (filed as { change: string }).change, second, both };
}
const MONTH = "(10) October 2026 Receipts";

describe("a record whose line never landed, once the payment was filed again", () => {
  it("goes to Duplicates when its own filing is undone, and the later filing keeps its line and its record", async () => {
    const { w, first, second, both } = await filedAgain();
    expect(await undoCash(w, first)).toBeNull();
    expect([folderOf(w, 0), folderOf(w, 1), shown(w)]).toEqual(["Duplicates", MONTH, both]);
    expect(await undoCash(w, first)).toMatch(/^Already undone/);

    expect(await undoCash(w, second)).toBeNull();
    expect([folderOf(w, 1), shown(w)]).toEqual(["Duplicates", [lineShown(BANK, 10000)]]);
  });

  it("goes there too once the later filing is undone", async () => {
    const { w, first, second } = await filedAgain();
    expect(await undoCash(w, second)).toBeNull();
    expect(await undoCash(w, first)).toBeNull();
    expect([folderOf(w, 0), folderOf(w, 1), shown(w)]).toEqual(["Duplicates", "Duplicates", [lineShown(BANK, 10000)]]);
  });

  it("stays while a line shows it, wherever a person put it", async () => {
    const { w, first } = await filedAgain();
    const [record] = w.drive.files.filter((f) => f.name.startsWith(PAID.vendor));
    gridOf(w)[0]![6] = cell("", { chipUris: [`https://drive.google.com/file/d/${record!.id}/view`] });
    expect(await undoCash(w, first)).not.toBeNull();
    expect([folderOf(w, 0), shown(w).length]).toEqual([MONTH, 2]);
  });
});
