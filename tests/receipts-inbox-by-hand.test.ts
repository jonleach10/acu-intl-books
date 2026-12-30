// The admin's own filings (by-hand.ts) on the fakes, through the write path and the log, with undos the app's own code makes:
// what each action does, says and refuses, and that a run finds nothing left to do after it. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { joinSheets } from "../src/shared/finance-sheets/join";
import { GivenIds } from "../src/shared/given-ids";
import { bankLineSubjects } from "../src/shared/items/bank-lines";
import type { NamedLines } from "../src/shared/items/named-lines";
import { moneyOf } from "../src/shared/program-format";
import { keptWords } from "../src/shared/undo/words";
import { cell } from "../src/sandbox/fakes/sheets";
import {
  type AsideReason,
  type Ask,
  BY_HAND_CHANGED,
  BY_HAND_SAYS,
  type CopyOf,
  planByHand,
} from "../src/tools/receipts-inbox/by-hand";
import { lookByHand } from "../src/tools/receipts-inbox/by-hand-look";
import { openReceipts } from "../src/tools/receipts-inbox/known-receipts";
import { MDR_NOTE } from "../src/tools/receipts-inbox/mdr";
import { LATER_VERSION, lineMark, readStored } from "../src/tools/receipts-inbox/stored-scan";
import {
  breaking,
  click,
  doIt,
  everything,
  type HandWorld,
  handWorld,
  itemLines,
  itemsNow,
  lineAt,
  onOf,
  openItem,
  openNow,
  picture,
  planNow,
  readStep,
  say,
  settle,
  storeOn,
} from "./helpers/by-hand-world";
import {
  addScan,
  bankLine,
  chips,
  isInInbox,
  type Line,
  logOf,
  NOVEMBER,
  OCTOBER,
  READ,
  RECEIPT,
  runStep,
  undoOf,
  whyKept,
} from "./helpers/file-step-world";
import { besideInbox, folderPaths } from "./helpers/scan-files";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const [NO_ROW, UNSURE] = [2, 3];
const DETAILS = 4;
const BAKERY: Line = ["06.10.2026", "Example Bakery", "€13.40"];
const TIPPED: Line = ["06.10.2026", "Example Bakery", "€16.00"];
const BOOKS: Line = ["12.10.2026", "Example Books", "€30.00"];
const KNOWN = {
  rules: [],
  personalCards: [],
  today: { year: 2026, month: 11, day: 14 },
  oldestYear: null,
  named: new Map(),
};
const gridOf = (w: HandWorld, tab = OCTOBER) => w.sheets.tab(tab).grid;
const fileOf = (w: HandWorld, id: string) => w.drive.files.find((f) => f.id === id)!;
const decidedOn = (w: HandWorld, id: string) => readStored(fileOf(w, id).properties ?? {}).stored.decisions;
const folderOf = (w: HandWorld, id: string) => w.drive.folders.find((f) => f.id === fileOf(w, id).folderId)!.name;

/** October with these lines, and one scan of the bakery's receipt with an open item. */
async function oneScan(lines: Line[], kind = UNSURE, over: Parameters<typeof addScan>[2] = {}, decisions = {}) {
  const w = await handWorld(lines);
  const scan = addScan(w, "Scan 0001", over, decisions);
  openItem(w, kind, scan);
  await settle(w);
  return { w, scan };
}

/** The bakery's receipt on two pages, each a scan. */
async function twoPages(lines: Line[], over: Parameters<typeof addScan>[2] = {}) {
  const w = await handWorld(lines);
  const first = addScan(w, "Page 1", over, { pages: 2 });
  const page = addScan(w, "Page 2", over, { partOf: { fileId: first, place: 2 } });
  openItem(w, UNSURE, first);
  await settle(w);
  return { w, first, page };
}

const OCTOBERS_FOLDER = ["2026 Demo Finances", "Demo test", "(10) October 2026 Receipts"];
/** Two Macs made this folder at once: Drive's search shows only the newer one, until it has `caughtUp`. */
async function twoFolders(w: HandWorld, path: readonly string[]): Promise<[older: string, newer: string]> {
  const above = w.drive.addPath(path.slice(0, -1));
  w.drive.isSearchLate = true;
  const older = await w.drive.createFolder(above, path.at(-1)!);
  w.drive.isSearchLate = false;
  return [older, await w.drive.createFolder(above, path.at(-1)!)];
}
const caughtUp = (w: HandWorld): void => w.drive.unlisted.clear();

/**
 * A run on what is there now, its reading step and then its file step: what they raise and settle, and how many receipts it
 * did anything with.
 */
async function runAfter(w: HandWorld) {
  const read = await readStep(w);
  const { result, outcome } = await runStep(w, {
    scans: storeOn(w, w.ports),
    open: openNow(w),
    unread: read.told,
  });
  const { leftOut, problems } = result;
  const [raise, over] = [
    [...read.raise, ...result.raise],
    [...read.settle, ...result.settle],
  ];
  return { counts: outcome.counts, raise, over, leftOut, problems };
}
const NOTHING_LEFT = { counts: { filed: 0 }, raise: [], over: [], leftOut: [], problems: [] };

/** The click's rows in the log: its Changes, and whether a run wrote any. */
async function logged(w: HandWorld) {
  const { changes, rows, runs } = await logOf(w);
  return { changes: [...changes.values()], runRows: rows.filter((r) => r.kind.startsWith("run ")), runs };
}

const onLine = (w: HandWorld, scan: string, row = 2, over: Partial<Extract<Ask, { do: "file" }>> = {}): Ask => ({
  do: "file",
  scan,
  line: lineAt(w, OCTOBER, row),
  ...over,
});

describe("filing on a line", () => {
  it("says where it files to, files it there, and closes its item, all in one Change of a single action", async () => {
    const { w, scan } = await oneScan([BOOKS, BAKERY]);
    const { plan, written } = await doIt(w, onLine(w, scan, 3));
    expect(plan).toMatchObject({
      filesTo: "Files to: Example Bakery, 06.10.2026, €13.40, October",
      goesTo: { folder: "(10) October 2026 Receipts", name: "Example Bakery_€13.40_06.10.2026.pdf" },
      note: null,
      differs: { ask: false },
      raises: null,
      needs: null,
      state: "to do",
    });
    expect(chips(w)).toEqual([[`${OCTOBER} ${BAKERY.join(" ")}`, scan]]);
    expect(fileOf(w, scan).name).toBe("Example Bakery_€13.40_06.10.2026.pdf");
    expect(folderOf(w, scan)).toBe("(10) October 2026 Receipts");
    expect(itemsNow(w)).toEqual([[UNSURE, "closed", scan]]);

    const { changes, runRows, runs } = await logged(w);
    expect([changes.length, runRows, runs.map((r) => r.kind)]).toEqual([1, [], ["single action"]]);
    expect(written).toEqual({ is: "done", change: changes[0]!.id });
    expect(changes[0]!.why).toBe("The admin filed a receipt");
    expect(itemLines(w)[0]).toMatchObject({
      how: "The admin filed it",
      change: changes[0]!.id,
      resolvedBy: { person: "The admin (admin@example.org)" },
    });
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("needs a reason when the amounts differ, and keeps it on the file, in the Why and after what Details hold", async () => {
    const { w, scan } = await oneScan([TIPPED]);
    gridOf(w)[1]![DETAILS] = cell("Lunch for guests");
    const bare = await planNow(w, onLine(w, scan));
    expect(bare).toMatchObject({
      ok: true,
      differs: { ask: true, tipOffered: true, differenceCents: 260 },
      needs: { field: "reason", why: "Choose why the amounts differ: Tip or Other." },
    });
    const before = everything(w);
    const refused = await click(w, onLine(w, scan), bare.ok ? bare.mark : "");
    expect(refused.checked).toMatchObject({ ok: false, changed: false });
    expect(everything(w)).toBe(before);

    // The mark of the plan with no reason yet holds once there is one.
    const ask = onLine(w, scan, 2, { reason: { kind: "tip" }, words: "for the team" });
    const { written } = await click(w, ask, bare.ok ? bare.mark : "");
    expect(written).toMatchObject({ is: "done" });
    const note = "Receipt €13.40; charge €16.00: tip; for the team";
    expect((await planByHand(await lookByHand(w.ports, onOf(w)), ask)).ok).toBe(true);
    expect(gridOf(w)[1]![DETAILS]!.text).toBe(`Lunch for guests; ${note}`);
    expect(decidedOn(w, scan).difference).toEqual({ kind: "tip" });
    expect((await logged(w)).changes.map((c) => c.why)).toEqual(["The admin filed a receipt: tip"]);
    // The line's amount names the file.
    expect(fileOf(w, scan).name).toBe("Example Bakery_€16.00_06.10.2026.pdf");
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("puts a receipt of two pages on the line as one file, and closes the items of both", async () => {
    const { w, first, page } = await twoPages([BAKERY]);
    openItem(w, 4, page, { what: "Scan" });
    const { plan, written } = await doIt(w, onLine(w, first));
    expect(written).toMatchObject({ is: "done" });
    const [[, combined]] = chips(w) as [[string, string]];
    expect({ folder: folderOf(w, combined), name: fileOf(w, combined).name }).toEqual(plan.goesTo);
    expect(Buffer.from(w.drive.bytes.get(combined)!).toString()).toBe("Page 1Page 2");
    expect([first, page].map((id) => folderOf(w, id))).toEqual(Array(2).fill("(10) October 2026 Receipts"));
    expect(itemsNow(w).map(([, state]) => state)).toEqual(["closed", "closed"]);
    expect((await logged(w)).changes).toHaveLength(1);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("goes by the bank line for the month's folder, whatever month the receipt is of", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    gridOf(w, NOVEMBER).push(bankLine(["02.11.2026", "Example Bakery", "€13.40"]));
    await doIt(w, { do: "file", scan, line: lineAt(w, NOVEMBER, 2) });
    expect(folderOf(w, scan)).toBe("(11) November 2026 Receipts");
    expect(fileOf(w, scan).name).toBe("Example Bakery_€13.40_02.11.2026.pdf");
  });

  it("puts a Missing Receipt Form only on a line of its own amount and date, with its note", async () => {
    const { w, scan } = await oneScan([BAKERY, BOOKS], UNSURE, { date: "06.10.2026" }, { mdr: true });
    expect(await planNow(w, onLine(w, scan, 3))).toEqual({ ok: false, why: BY_HAND_SAYS.otherForm });
    const { plan } = await doIt(w, onLine(w, scan));
    expect(plan.note).toBe(MDR_NOTE);
    expect(gridOf(w)[1]![DETAILS]!.text).toBe(MDR_NOTE);
    expect(fileOf(w, scan).name).toMatch(/_MDR\.pdf$/);
    expect(plan.goesTo!.name).toBe(fileOf(w, scan).name);
  });

  it("takes a receipt paid in cash or with a personal card, on the line the admin names", async () => {
    for (const read of [{ paidBy: "cash" as const }, { card: "1111" }]) {
      const { w, scan } = await oneScan([BAKERY], NO_ROW, read);
      w.program = { ...w.program, personalCards: ["1111"] };
      await doIt(w, onLine(w, scan));
      expect(chips(w).map(([, id]) => id)).toEqual([scan]);
      expect(await runAfter(w)).toEqual(NOTHING_LEFT);
    }
  });

  it.each<[string, (w: HandWorld, scan: string) => unknown, string | RegExp]>([
    ["the line has a receipt", (w) => (gridOf(w)[1]![RECEIPT] = cell("N/A")), BY_HAND_SAYS.hasReceipt],
    [
      "the scan is gone",
      (w) => (w.drive.files = w.drive.files.filter((f) => f.name !== "Scan 0001.pdf")),
      BY_HAND_SAYS.notHere,
    ],
    ["it was set aside", (w, scan) => stamp(w, scan, { "scan.discarded": "Private" }), BY_HAND_SAYS.setAside],
    ["a newer version saved it", (w, scan) => stamp(w, scan, { "scan.v": "2" }), /newer version/],
    [
      "it is on another line",
      (w, scan) => {
        gridOf(w).push(bankLine(BOOKS));
        gridOf(w)[2]![RECEIPT] = cell("", { chipUris: [`https://drive.google.com/file/d/${scan}/view`] });
      },
      "This receipt is on a bank line already: Example Books, 12.10.2026, €30.00, October. Undo that first.",
    ],
    ["somebody typed in its item", (w) => (itemCell(w, "How").text = "by phone"), /has something under Resolved/],
  ])("can't be done when %s, and says why", async (_, spoil, why) => {
    const { w, scan } = await oneScan([BAKERY]);
    const ask = onLine(w, scan);
    await spoil(w, scan);
    const plan = await planNow(w, ask);
    expect(plan).toEqual({ ok: false, why: typeof why === "string" ? why : (expect.stringMatching(why) as string) });
    const before = everything(w);
    expect((await click(w, ask, "")).checked.ok).toBe(false);
    expect(everything(w)).toBe(before);
  });

  it("isn't done when the note can't be added to Details that hold a link or a formula", async () => {
    for (const held of [{ links: ["https://example.org"] }, { formula: true as const }]) {
      const { w, scan } = await oneScan([TIPPED]);
      gridOf(w)[1]![DETAILS] = cell("See there", held);
      expect(await planNow(w, onLine(w, scan))).toEqual({ ok: false, why: BY_HAND_SAYS.detailsHeld });
    }
  });

  it("refuses a receipt whose content the month's folder has already, with nothing written", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    const month = w.drive.addPath(["2026 Demo Finances", "Demo test", "(10) October 2026 Receipts"]);
    w.drive.putFile(month, "By hand.pdf", Buffer.from("Scan 0001"));
    const plan = await planNow(w, onLine(w, scan));
    const before = everything(w);
    const { written } = await click(w, onLine(w, scan), plan.ok ? plan.mark : "");
    expect(written).toMatchObject({ is: "refused", why: BY_HAND_SAYS.sameContent });
    expect(everything(w)).toBe(before);
  });

  it("clicked twice files once, and the second click is told that it's done", async () => {
    const { w, scan } = await oneScan([BAKERY, BAKERY]);
    const ask = onLine(w, scan);
    const plan = await planNow(w, ask);
    const mark = plan.ok ? plan.mark : "";
    await click(w, ask, mark);
    const after = everything(w);
    expect((await click(w, ask, mark)).written).toEqual({ is: "done", change: null });
    // Nor does it go on the other line that looks the same.
    const other = await planNow(w, onLine(w, scan, 3));
    expect(other).toMatchObject({ ok: false, why: expect.stringContaining("on a bank line already") as string });
    expect(everything(w)).toBe(after);
    expect((await logged(w)).changes).toHaveLength(1);
  });
});

describe("filing on a line with an old N/A", () => {
  const CATEGORY = 3;
  const NOTE = "No receipt needed: bank fee";
  const WAS_NA: Line = ["06.10.2026", "Example Bakery", "€11.11"];
  const WAS_NA_TIPPED: Line = ["06.10.2026", "Example Bakery", "€13.32"];
  const READS = { amount: "€11.11" };
  /** The bakery's line as a run marked it, with another Category since, and its scan. */
  async function marked(line = WAS_NA) {
    const made = await oneScan([line], UNSURE, READS);
    const row = gridOf(made.w)[1]!;
    [row[CATEGORY], row[DETAILS], row[RECEIPT]] = [cell("Meals"), cell(NOTE), cell("N/A")];
    return made;
  }
  /** Receipt, or the file it points at, and Details. */
  const both = (w: HandWorld) => {
    const { text, chipUris } = gridOf(w)[1]![RECEIPT]!;
    return [chipUris.length > 0 ? chips(w)[0]![1] : text, gridOf(w)[1]![DETAILS]!.text];
  };
  const markOf = async (w: HandWorld, ask: Ask) => {
    const plan = await planNow(w, ask);
    return plan.ok ? plan.mark : "";
  };
  /** What the log says of the finance sheet's cells: the column, the old value and the new one. */
  const cellsLogged = async (w: HandWorld) =>
    (await logOf(w)).rows
      .filter((r) => r.kind === "cell" && r.where === "Finance sheet")
      .map((r) => [r.column, r.oldExact, r.newExact.replace(/:.*/, "")]);

  it("says so first, clears its note with it, and one undo brings both back", async () => {
    const { w, scan } = await marked();
    const { plan, written } = await doIt(w, onLine(w, scan));
    expect([plan.replaces, plan.note, plan.needs]).toEqual([BY_HAND_SAYS.oldMark, null, null]);
    expect(both(w)).toEqual([scan, ""]);
    expect(gridOf(w)[1]![CATEGORY]!.text).toBe("Meals");
    expect(await cellsLogged(w)).toEqual([
      ["Receipt", "text:N/A", "chip"],
      ["Details", `text:${NOTE}`, "empty"],
      // Every filing writes its chip once more, for the file's new name.
      ["Receipt", `chip:${scan}`, "chip"],
    ]);
    expect((await logged(w)).changes).toHaveLength(1);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);

    await undoOf(w, written.is === "done" ? written.change! : "", scan);
    expect([both(w), isInInbox(w, scan)]).toEqual([["N/A", NOTE], true]);
    // Nor does a run touch it after that, and the admin can file it again.
    expect([(await runAfter(w)).counts, both(w)]).toEqual([{ filed: 0 }, ["N/A", NOTE]]);
    expect((await doIt(w, onLine(w, scan))).written.is).toBe("done");
  });

  it("puts the filing's own note in the place of the run's, and undo brings the run's back", async () => {
    const { w, scan } = await marked(WAS_NA_TIPPED);
    const { plan, written } = await doIt(w, onLine(w, scan, 2, { reason: { kind: "tip" } }));
    expect(plan.replaces).toBe(BY_HAND_SAYS.oldMark);
    expect(both(w)).toEqual([scan, "Receipt €11.11; charge €13.32: tip"]);
    await undoOf(w, written.is === "done" ? written.change! : "", scan);
    expect(both(w)).toEqual(["N/A", NOTE]);
  });

  it("stopped at any call with both cells changed, and before its item is closed, is undone whole", async () => {
    const order = await (async () => {
      const { w, scan } = await marked();
      const { ports, count } = breaking(w, 0, "before it lands");
      await click(w, onLine(w, scan), await markOf(w, onLine(w, scan)), { ports });
      return count.order;
    })();
    // A stop between the log's row for the item and its write is kept by undo on every line, with an N/A or not.
    const closing = order.lastIndexOf("log.batchUpdate") + 1;
    let undone = 0;
    for (const when of ["before it lands", "after it lands"] as const)
      for (let at = 1; at < closing; at++) {
        const { w, scan } = await marked();
        const ask = onLine(w, scan);
        const mark = await markOf(w, ask);
        await click(w, ask, mark, { ports: breaking(w, at, when).ports }).catch(() => undefined);
        if (both(w)[0] !== scan) continue;
        const { changes } = await logged(w);
        await undoOf(w, changes[0]!.id, scan);
        expect([changes.length, both(w), isInInbox(w, scan)], `${when}, call ${at}`).toEqual([1, ["N/A", NOTE], true]);
        undone++;
      }
    expect(undone).toBeGreaterThan(2);
  });

  it.each(["before it lands", "after it lands"])(
    "has both cells or neither back when its undo stops at their write, %s, and the next undo does the rest",
    async (when) => {
      const { w, scan } = await marked();
      const { written } = await doIt(w, onLine(w, scan));
      const change = written.is === "done" ? written.change! : "";
      const write = w.sheets.writeCells.bind(w.sheets);
      w.sheets.writeCells = async (...args) => {
        if (when === "after it lands") await write(...args);
        throw new Error("Google is down");
      };
      await expect(undoOf(w, change, scan)).rejects.toThrow();
      w.sheets.writeCells = write;
      expect(both(w)).toEqual(when === "after it lands" ? ["N/A", NOTE] : [scan, ""]);
      await undoOf(w, change, scan);
      expect([both(w), isInInbox(w, scan)]).toEqual([["N/A", NOTE], true]);
    },
  );

  it("isn't undone once somebody wrote in Details, and says so", async () => {
    const { w, scan } = await marked();
    await doIt(w, onLine(w, scan));
    gridOf(w)[1]![DETAILS] = cell("Lunch");
    const [why] = await whyKept(w, scan, "each");
    expect(keptWords(why!, w.program)).toBe("Changed by hand in the sheet since the run");
    expect(both(w)).toEqual([scan, "Lunch"]);
  });

  it.each<[string, (row: ReturnType<typeof gridOf>[number]) => unknown]>([
    ["Details are empty", (row) => (row[DETAILS] = cell(""))],
    ["Details are a person's", (row) => (row[DETAILS] = cell("Agreed with the shop"))],
    [
      "Details are the run's, changed by hand",
      (row) => (row[DETAILS] = cell("No receipt needed: the shop has closed")),
    ],
    ["a person's words stand after the run's", (row) => (row[DETAILS] = cell(`${NOTE}; ask Someone`))],
    ["a person's words stand before the run's", (row) => (row[DETAILS] = cell(`Ask Someone; ${NOTE}`))],
    ["one letter of Details is changed", (row) => (row[DETAILS] = cell("No receipt needed: bank fees"))],
    ["Details are in another language", (row) => (row[DETAILS] = cell("Kein Beleg nötig: Bankgebühr"))],
    ["Details have a space after them", (row) => (row[DETAILS] = cell(`${NOTE} `))],
    ["Details have a line break before them", (row) => (row[DETAILS] = cell(`\n${NOTE}`))],
    ["the N/A has a space after it", (row) => (row[RECEIPT] = cell("N/A "))],
    ["Details have a link", (row) => (row[DETAILS] = cell(NOTE, { links: ["https://example.org"] }))],
    ["Details come from a formula", (row) => (row[DETAILS] = cell(NOTE, { formula: true }))],
    ["its Category needs no receipt", (row) => (row[CATEGORY] = cell("Bank Fees"))],
    ["the N/A is typed another way", (row) => (row[RECEIPT] = cell("n/a"))],
    ["the N/A has words with it", (row) => (row[RECEIPT] = cell("N/A, bank fee"))],
    ["the N/A has a link", (row) => (row[RECEIPT] = cell("N/A", { links: ["https://example.org"] }))],
    ["the N/A comes from a formula", (row) => (row[RECEIPT] = cell("N/A", { formula: true }))],
  ])("is refused as today when %s, with nothing written", async (_, change) => {
    const { w, scan } = await marked();
    change(gridOf(w)[1]!);
    const ask = onLine(w, scan);
    expect(await planNow(w, ask)).toEqual({ ok: false, why: BY_HAND_SAYS.hasReceipt });
    const before = everything(w);
    expect((await click(w, ask, "")).checked.ok).toBe(false);
    expect(everything(w)).toBe(before);
  });

  const SINCE: [string, (w: HandWorld) => unknown][] = [
    ["Details", (w) => (gridOf(w)[1]![DETAILS] = cell("Lunch"))],
    ["Details, to a run's other words", (w) => (gridOf(w)[1]![DETAILS] = cell("No receipt needed: refund"))],
    [
      "Receipt, to a file",
      (w) => (gridOf(w)[1]![RECEIPT] = cell("", { chipUris: ["https://drive.google.com/file/d/x/view"] })),
    ],
    ["Receipt, to nothing", (w) => (gridOf(w)[1]![RECEIPT] = cell(""))],
    ["the Category", (w) => (gridOf(w)[1]![CATEGORY] = cell("Travel"))],
    ["the Category, to one that needs no receipt", (w) => (gridOf(w)[1]![CATEGORY] = cell("Bank Fees"))],
  ];
  it.each(SINCE)("is refused when somebody changed %s since, with nothing written or logged", async (_, change) => {
    for (const when of ["before the click", "after its check"]) {
      const { w, scan } = await marked();
      const ask = onLine(w, scan);
      const mark = await markOf(w, ask);
      let before = "";
      const between = () => {
        change(w);
        before = everything(w);
      };
      if (when === "before the click") between();
      const { checked, written } = await click(w, ask, mark, when === "before the click" ? {} : { between });
      expect(written === null ? checked.ok : written.is, when).toBe(written === null ? false : "refused");
      expect(everything(w), when).toBe(before);
      expect((await logged(w)).changes, when).toEqual([]);
    }
  });

  it.each(SINCE)("leaves both cells alone when %s changes just before the line's write", async (_, change) => {
    const { w, scan } = await marked();
    const ask = onLine(w, scan, 2);
    const mark = await markOf(w, ask);
    // The write path's own read of the tab, right before the log's rows and the write.
    const { count } = await (async () => {
      const twin = await marked();
      const b = breaking(twin.w, 0, "before it lands");
      await click(twin.w, onLine(twin.w, twin.scan), await markOf(twin.w, onLine(twin.w, twin.scan)), {
        ports: b.ports,
      });
      return b;
    })();
    const writes = count.order.indexOf("sheet.writeCells");
    const lastRead = count.order.lastIndexOf("sheet.readCells", writes);
    let after: unknown[] = [];
    const { ports } = breaking(w, lastRead + 1, async () => {
      change(w);
      after = both(w);
    });
    const { written } = await click(w, ask, mark, { ports });
    expect(written!.is).not.toBe("done");
    expect([both(w), isInInbox(w, scan)]).toEqual([after, true]);
    expect(await cellsLogged(w)).toEqual([]);
  });

  it("clicked twice files once", async () => {
    const { w, scan } = await marked();
    const ask = onLine(w, scan);
    const mark = await markOf(w, ask);
    expect((await click(w, ask, mark)).written!.is).toBe("done");
    const after = everything(w);
    expect((await click(w, ask, mark)).written).toEqual({ is: "done", change: null });
    expect(everything(w)).toBe(after);
  });

  it.each([
    ["with no note of its own", WAS_NA, {}, ""],
    ["with one", WAS_NA_TIPPED, { reason: { kind: "tip" as const } }, "Receipt €11.11; charge €13.32: tip"],
  ])(
    "stopped at any call, %s, has both cells changed or neither, and the same click finishes",
    async (_, line, more, note) => {
      const total = await (async () => {
        const { w, scan } = await marked(line);
        const ask = onLine(w, scan, 2, more);
        const { ports, count } = breaking(w, 0, "before it lands");
        await click(w, ask, await markOf(w, ask), { ports });
        return count.calls;
      })();
      const seen = new Set<string>();
      for (const when of ["before it lands", "after it lands"] as const)
        for (let at = 1; at <= total; at++) {
          const { w, scan } = await marked(line);
          const ask = onLine(w, scan, 2, more);
          const mark = await markOf(w, ask);
          await click(w, ask, mark, { ports: breaking(w, at, when).ports }).catch(() => undefined);
          const now = both(w);
          expect(
            [
              ["N/A", NOTE],
              [scan, note],
            ],
            `${when}, call ${at}`,
          ).toContainEqual(now);
          seen.add(now[0]!);
          expect((await click(w, ask, mark)).written!.is, `${when}, call ${at}`).toBe("done");
          expect(both(w), `${when}, call ${at}`).toEqual([scan, note]);
        }
      expect(seen.size).toBeGreaterThan(1);
    },
  );

  it.each([
    ["with no note of its own", WAS_NA, {}, ""],
    ["with one", WAS_NA_TIPPED, { reason: { kind: "tip" as const } }, "Receipt €11.11; charge €13.32: tip"],
  ])(
    "goes in as a link when Google refuses the chip, %s, both cells in one write each time",
    async (_, line, more, note) => {
      const { w, scan } = await marked(line);
      const write = w.sheets.writeCells.bind(w.sheets);
      const sent: number[][] = [];
      w.sheets.writeCells = async (id, writes) => {
        sent.push(writes.map((x) => x.col).sort());
        if (writes.some((x) => x.value.kind === "fileChip"))
          throw Object.assign(new Error("No chips"), { status: 400 });
        return write(id, writes);
      };
      const { written } = await doIt(w, onLine(w, scan, 2, more));
      expect(sent.length).toBeGreaterThan(1);
      for (const cols of sent) expect(cols).toEqual([DETAILS, RECEIPT]);
      expect(gridOf(w)[1]![RECEIPT]!.links).toEqual([expect.stringContaining(scan)]);
      expect(gridOf(w)[1]![DETAILS]!.text).toBe(note);
      await undoOf(w, written.is === "done" ? written.change! : "", scan);
      expect(both(w)).toEqual(["N/A", NOTE]);
    },
  );

  it("takes a receipt of two pages", async () => {
    const { w, first } = await twoPages([WAS_NA], READS);
    const row = gridOf(w)[1]!;
    [row[CATEGORY], row[DETAILS], row[RECEIPT]] = [cell("Meals"), cell(NOTE), cell("N/A")];
    expect((await doIt(w, onLine(w, first))).written.is).toBe("done");
    expect([chips(w).length, both(w)[1]]).toEqual([1, ""]);
  });

  it("is never filled by a run, also with the line named for the receipt", async () => {
    for (const isMarked of [true, false]) {
      const { w, scan } = isMarked ? await marked() : await oneScan([WAS_NA], UNSURE, READS);
      const [line] = bankLineSubjects(OCTOBER, gridOf(w), moneyOf(w.program));
      w.confirmed.set(scan, line!.subject!);
      w.stored.set(scan, { read: { ...READ, ...READS }, decisions: {} });
      const before = JSON.stringify(gridOf(w));
      const { outcome } = await runStep(w, { open: openNow(w) });
      // The same run fills the line when there is no N/A.
      expect([outcome.counts.filed, JSON.stringify(gridOf(w)) === before]).toEqual(isMarked ? [0, true] : [1, false]);
    }
  });
});

/** What the Mac reads on the bakery's receipt. */
const TILL = "Example Bakery\n05.10.2026 09:42\nRolls 13,40\nSumme 13,40 EUR\nKartenzahlung";
const readingOn = (w: HandWorld, id: string) => readStored(fileOf(w, id).properties ?? {}).stored.reading;

/** October with these lines, and one picture that no reading is stored for, with the item the reading step gives it. */
async function onePicture(lines: Line[], says: Parameters<typeof picture>[2] = TILL) {
  const w = await handWorld(lines);
  const scan = picture(w, "Picture", says);
  await settle(w);
  await readStep(w, { store: true });
  return { w, scan };
}

describe("a receipt with no reading stored", () => {
  it("files on the line it looks like, and the same Change stores what it reads as there, as read for that line", async () => {
    const { w, scan } = await onePicture([BAKERY, BOOKS]);
    expect(itemsNow(w)).toEqual([[UNSURE, "open", scan]]);
    const { plan, written } = await doIt(w, onLine(w, scan));
    expect(plan).toMatchObject({
      needs: null,
      differs: { ask: false },
      reads: { vendor: "Example Bakery", amount: "€13.40", date: "05.10.2026", isNew: true, isTotalSure: true },
    });
    expect(readingOn(w, scan)).toMatchObject({
      by: "line",
      read: { vendor: "Example Bakery", amount: "€13.40", date: "05.10.2026", kind: "receipt", paidBy: "card" },
    });
    expect([chips(w).map(([, id]) => id), itemsNow(w)]).toEqual([[scan], [[UNSURE, "closed", scan]]]);
    const { changes } = await logged(w);
    const click = changes.filter((c) => c.why === "The admin filed a receipt");
    expect(click.map((c) => c.id)).toEqual([written.is === "done" && written.change]);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);

    await undoOf(w, click[0]!.id, scan);
    expect([readingOn(w, scan), chips(w), isInInbox(w, scan)]).toEqual([null, [], true]);
  });

  it("files on a line whose vendor has / and _ in its name", async () => {
    const { w, scan } = await onePicture(
      [["10.10.2026", "Example Foto/Video_Shop", "€44.00"]],
      "Example Foto/Video_Shop\n09.10.2026\nSumme 44,00 EUR\nKartenzahlung",
    );
    const { plan } = await doIt(w, onLine(w, scan));
    expect(plan.filesTo).toBe("Files to: Example Foto/Video_Shop, 10.10.2026, €44.00, October");
    expect(readingOn(w, scan)!.read).toMatchObject({ vendor: "Example Foto-Video-Shop" });
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("asks why when its own total isn't what the bank took, such as a tip, and files only with a reason", async () => {
    const { w, scan } = await onePicture([TIPPED]);
    const plan = await planNow(w, onLine(w, scan));
    expect(plan).toMatchObject({
      differs: { ask: true, tipOffered: true, differenceCents: 260 },
      needs: { field: "reason", why: "Choose why the amounts differ: Tip or Other." },
    });
    const mark = plan.ok ? plan.mark : "";
    const before = everything(w);
    expect((await click(w, onLine(w, scan), mark)).checked).toMatchObject({ ok: false, changed: false });
    expect(everything(w)).toBe(before);
    await click(w, onLine(w, scan, 2, { reason: { kind: "tip" } }), mark);
    expect(gridOf(w)[1]![DETAILS]!.text).toBe("Receipt €13.40; charge €16.00: tip");
    expect([readingOn(w, scan)!.read, decidedOn(w, scan).difference]).toMatchObject([
      { amount: "€13.40" },
      { kind: "tip" },
    ]);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("asks why also on a line the admin picks that nothing on the receipt speaks for", async () => {
    const { w, scan } = await onePicture([BAKERY, BOOKS]);
    const plan = await planNow(w, onLine(w, scan, 3));
    expect(plan).toMatchObject({ differs: { ask: true, differenceCents: 1660 }, needs: { field: "reason" } });
  });

  it("whose text can't be read files on the line the admin picks, and reads as that line", async () => {
    const { w, scan } = await onePicture([BAKERY, BOOKS], { ok: false, why: "no-text" });
    expect(itemsNow(w)).toEqual([[4, "open", scan]]);
    expect(await planNow(w, onLine(w, scan, 3))).toMatchObject({ needs: { field: "total" } });
    const { plan } = await doIt(w, onLine(w, scan, 3, { isTotalRight: true }));
    expect(plan).toMatchObject({ needs: null, note: null });
    expect(readingOn(w, scan)).toMatchObject({
      by: "line",
      read: { vendor: "Example Books", amount: "€30.00", date: "12.10.2026" },
    });
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("can't be filed while its PDF can't be fetched, and says so", async () => {
    const { w, scan } = await onePicture([BAKERY]);
    say(w, scan, TILL);
    for (const path of [...w.ports.disk.files.keys()]) w.ports.disk.files.delete(path);
    w.drive.download = () => Promise.reject(new Error("Google is down"));
    expect(await planNow(w, onLine(w, scan))).toEqual({ ok: false, why: BY_HAND_SAYS.notFetched });
  });

  it("whose text reads otherwise by the time of the click is shown again, and nothing is written", async () => {
    const { w, scan } = await onePicture([BAKERY]);
    const plan = await planNow(w, onLine(w, scan));
    say(w, scan, TILL.replace("05.10.2026", "04.10.2026"));
    const before = everything(w);
    const { checked } = await click(w, onLine(w, scan), plan.ok ? plan.mark : "");
    expect(checked).toMatchObject({ ok: false, changed: true, why: BY_HAND_CHANGED });
    expect(everything(w)).toBe(before);
  });

  it("of two pages stores what they read as together on both", async () => {
    const w = await handWorld([BAKERY]);
    const first = picture(w, "Page 1", "Example Bakery\n05.10.2026", { pages: 2 });
    const page = picture(w, "Page 2", "Summe 13,40 EUR\nKartenzahlung", { partOf: { fileId: first, place: 2 } });
    await settle(w);
    expect((await doIt(w, onLine(w, first))).written.is).toBe("done");
    for (const id of [first, page])
      expect(readingOn(w, id)).toMatchObject({ by: "line", read: { amount: "€13.40", date: "05.10.2026" } });
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it.each([
    [2024, "29.12.2024"],
    [2026, "06.10.2026"],
  ])("of two pages from 2024 names each page by its reading's day: from %i on the list on, %s", async (year, date) => {
    const w = await handWorld([BAKERY]);
    w.program = { ...w.program, financeSheets: [{ year, spreadsheetId: "demo-oldest", finishedOn: null }] };
    const first = picture(w, "Page 1", "Example Bakery\nBelegdatum 29.12.2024", { pages: 2 });
    const page = picture(w, "Page 2", "Summe 13,40 EUR\nKartenzahlung", { partOf: { fileId: first, place: 2 } });
    await settle(w);
    const { plan } = await doIt(w, onLine(w, first));
    // Their one file goes by the bank line, whatever the receipt says.
    expect(plan.goesTo!.name).toBe("Example Bakery_€13.40_06.10.2026.pdf");
    for (const id of [first, page]) {
      expect(readingOn(w, id)).toMatchObject({ read: { date } });
      expect(fileOf(w, id).name).toContain(`_${date}`);
    }
  });

  it("whose filing stopped before the scan moved is finished by the next run, by the reading the click stored", async () => {
    const { w, scan } = await onePicture([TIPPED]);
    w.drive.failMove = scan;
    expect((await doIt(w, onLine(w, scan, 2, { reason: { kind: "tip" } }))).written.is).toBe("part");
    w.drive.failMove = null;
    const { counts, over } = await runAfter(w);
    expect([counts, over]).toEqual([
      { filed: 0, finished: 1 },
      [{ kind: NO_ROW, fileId: scan, how: "Filed in a run" }],
    ]);
    expect([isInInbox(w, scan), decidedOn(w, scan).difference]).toEqual([false, { kind: "tip" }]);
  });

  it("with an IBAN in its text, which this Mac keeps, files all the same, and no plan, sheet, file or log has it", async () => {
    const { w, scan } = await onePicture([BAKERY, BOOKS], `${TILL}\nIBAN DE00123456781234567890`);
    expect(itemsNow(w)).toEqual([[UNSURE, "open", scan]]);
    const { plan, written } = await doIt(w, onLine(w, scan));
    expect(plan.reads).toMatchObject({ vendor: "Example Bakery", amount: "€13.40", isNew: true, isTotalSure: true });
    expect([written.is, chips(w).map(([, id]) => id)]).toEqual(["done", [scan]]);
    const kept = [...w.ports.disk.files].filter(([, bytes]) => Buffer.from(bytes).includes("DE00"));
    expect(kept.map(([path]) => path)).toEqual([expect.stringMatching(/\/[0-9a-f]{32}\.text\.json$/)]);
    const sheets = w.ports.spreadsheets.ids().map((id) => w.ports.sheet(id).tabs.map((t) => [t.title, t.grid]));
    expect(JSON.stringify([plan, written, w.drive.files, w.drive.folders, sheets])).not.toMatch(/DE00/);
  });

  it("with a bank identifier for a vendor names no file with it", async () => {
    const { w, scan } = await onePicture([["06.10.2026", "Shop DE00123456781234567890", "€13.40"]]);
    const { plan } = await doIt(w, onLine(w, scan));
    expect(fileOf(w, scan).name).toBe("Shop …_€13.40_06.10.2026.pdf");
    expect(plan.reads).toMatchObject({ vendor: "Shop …" });
    expect(JSON.stringify([plan, w.drive.files.filter((f) => !f.name.startsWith("Log "))])).not.toMatch(/DE00/);
  });

  it("on a line whose vendor is too long to store is finished by the same click after a stop", async () => {
    const long = "Example Bakery and Coffee House at the Old Town Hall Square in Musterstadt Centre";
    const { w, scan } = await onePicture([["06.10.2026", long, "€13.40"]]);
    const plan = await planNow(w, onLine(w, scan));
    const mark = plan.ok ? plan.mark : "";
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = () => Promise.reject(new Error("Google is down"));
    expect((await click(w, onLine(w, scan), mark)).written).toMatchObject({ is: "part" });
    w.sheets.writeCells = write;
    expect((await click(w, onLine(w, scan), mark)).written).toMatchObject({ is: "done" });
    expect(readingOn(w, scan)!.read).toMatchObject({ vendor: expect.stringMatching(/^Example Bakery .*…$/) as string });
  });

  it.each([
    ["names no total", "Example Books\n11.10.2026\nThank you"],
    ["names two", "Example Books\n11.10.2026\nSumme 19,20 EUR\nGesamtbetrag 24,80 EUR"],
  ])("that %s shows what it would store, and files only once the admin says the total is right", async (_, text) => {
    const { w, scan } = await onePicture([BOOKS], text);
    const plan = await planNow(w, onLine(w, scan));
    expect(plan).toMatchObject({
      reads: { vendor: "Example Books", date: "11.10.2026", amount: "€30.00", isNew: true, isTotalSure: false },
      needs: {
        field: "total",
        why: "The receipt's total isn't sure. Look at the receipt, and say whether it is €30.00.",
      },
    });
    const mark = plan.ok ? plan.mark : "";
    const before = everything(w);
    expect((await click(w, onLine(w, scan), mark)).checked).toMatchObject({ ok: false, changed: false });
    expect(everything(w)).toBe(before);
    expect((await click(w, onLine(w, scan, 2, { isTotalRight: true }), mark)).written!.is).toBe("done");
    expect(readingOn(w, scan)).toMatchObject({ by: "line", read: { amount: "€30.00", date: "11.10.2026" } });
  });

  it("whose link somebody typed in the line by hand is finished only once the admin says its total is right", async () => {
    const { w, scan } = await onePicture([BOOKS], "Example Books\n11.10.2026\nThank you");
    gridOf(w)[1]![RECEIPT] = cell("", { chipUris: [`https://drive.google.com/file/d/${scan}/view`] });
    const plan = await planNow(w, onLine(w, scan));
    expect(plan).toMatchObject({ state: "begun", reads: { isTotalSure: false }, needs: { field: "total" } });
    const mark = plan.ok ? plan.mark : "";
    const before = everything(w);
    expect((await click(w, onLine(w, scan), mark)).checked.ok).toBe(false);
    expect(everything(w)).toBe(before);
    expect((await click(w, onLine(w, scan, 2, { isTotalRight: true }), mark)).written!.is).toBe("done");
  });

  it("read for one line and then on none is worked out again for the next, and for a run and the pages", async () => {
    const garage: Line = ["06.10.2026", "Example Garage", "€30.00"];
    const w = await handWorld([garage, ["06.10.2026", "Example Bakery", "€44.00"]]);
    const scan = picture(w, "Picture", "06.10.2026\nSumme 30,00 EUR\nSumme 44,00 EUR\nKartenzahlung");
    openItem(w, UNSURE, scan);
    await settle(w);
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = () => Promise.reject(Object.assign(new Error("Not allowed"), { status: 403 }));
    const onGarage = onLine(w, scan, 2, { isTotalRight: true });
    const { plan, written } = await doIt(w, onGarage);
    expect(written).toMatchObject({ is: "part", done: ["What was decided about the receipt is saved."] });
    expect(readingOn(w, scan)).toMatchObject({ by: "line", read: { vendor: "Example Garage", amount: "€30.00" } });
    w.sheets.writeCells = write;

    // The line's own vendor and total aren't the receipt's.
    const other = await planNow(w, onLine(w, scan, 3));
    expect(other).toMatchObject({ reads: { vendor: "Example Bakery", amount: "€44.00" }, differs: { ask: false } });
    const { loaded } = (await lookByHand(w.ports, onOf(w))).years[0]!;
    const [open] = openReceipts(loaded.manifest, loaded);
    expect(await onOf(w).receipts.lines([open!], [], KNOWN)).toMatchObject([{ text: { from: "mac" } }]);

    // The same click still means the same, and finishes.
    const again = await click(w, onGarage, plan.mark);
    expect(again.written).toMatchObject({ is: "done" });
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("read for one line, and linked by hand on another, files as what it reads as on that other", async () => {
    const w = await handWorld([
      ["06.10.2026", "Example Garage", "€30.00"],
      ["06.10.2026", "Example Foto/Video_Shop", "€44.00"],
    ]);
    const scan = picture(w, "Picture", "06.10.2026\nSumme 30,00 EUR\nSumme 44,00 EUR\nKartenzahlung");
    await settle(w);
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = () => Promise.reject(Object.assign(new Error("Not allowed"), { status: 403 }));
    expect((await doIt(w, onLine(w, scan, 2, { isTotalRight: true }))).written.is).toBe("part");
    w.sheets.writeCells = write;
    gridOf(w)[2]![RECEIPT] = cell("", { chipUris: [`https://drive.google.com/file/d/${scan}/view`] });

    const other = onLine(w, scan, 3, { isTotalRight: true });
    const { plan } = await doIt(w, other);
    expect(plan).toMatchObject({ state: "begun", reads: { vendor: "Example Foto-Video-Shop", isNew: true } });
    expect(fileOf(w, scan).name).toBe("Example Foto-Video-Shop_€44.00_06.10.2026.pdf");
    expect(readingOn(w, scan)).toMatchObject({ by: "line", read: { vendor: "Example Foto-Video-Shop" } });
    // It's that line's own now, in the form the scan stores it.
    expect(await planNow(w, onLine(w, scan, 3))).toMatchObject({ state: "done", reads: { isNew: false }, needs: null });
  });

  it.each([1, 2])(
    "of %i pages read for one line, and linked by hand on another of the same vendor, files as what it reads as there",
    async (count) => {
      const w = await handWorld([
        ["06.10.2026", "Example Bakery", "€30.00"],
        ["12.10.2026", "Example Bakery", "€44.00"],
      ]);
      const text = "Example Bakery\nSumme 30,00 EUR\nSumme 44,00 EUR\nKartenzahlung";
      const scan = picture(w, "Page 1", text, count === 2 ? { pages: 2 } : {});
      const pages = [scan];
      if (count === 2) pages.push(picture(w, "Page 2", "Thank you", { partOf: { fileId: scan, place: 2 } }));
      await settle(w);
      const write = w.sheets.writeCells.bind(w.sheets);
      w.sheets.writeCells = () => Promise.reject(Object.assign(new Error("Not allowed"), { status: 403 }));
      expect((await doIt(w, onLine(w, scan, 2, { isTotalRight: true }))).written.is).toBe("part");
      w.sheets.writeCells = write;
      for (const id of pages)
        expect(readingOn(w, id)).toMatchObject({ by: "line", read: { amount: "€30.00", date: "06.10.2026" } });
      const combined = w.drive.files.find((f) => f.appProperties?.mergedFrom === scan);
      const linked = count === 2 ? combined!.id : scan;
      gridOf(w)[2]![RECEIPT] = cell("", { chipUris: [`https://drive.google.com/file/d/${linked}/view`] });

      const { plan } = await doIt(w, onLine(w, scan, 3, { isTotalRight: true }));
      expect(plan).toMatchObject({ state: "begun", reads: { amount: "€44.00", date: "12.10.2026", isNew: true } });
      for (const id of pages) {
        expect(fileOf(w, id).name).toMatch(/^Example Bakery_€44\.00_12\.10\.2026/);
        expect(readingOn(w, id)).toMatchObject({ by: "line", read: { amount: "€44.00", date: "12.10.2026" } });
      }
    },
  );

  it("read for its line with a total the admin said is right is finished without asking for that again", async () => {
    const { w, scan } = await onePicture([BOOKS], "Example Books\n11.10.2026\nThank you");
    w.drive.failMove = scan;
    expect((await doIt(w, onLine(w, scan, 2, { isTotalRight: true }))).written.is).toBe("part");
    w.drive.failMove = null;
    const { plan, written } = await doIt(w, onLine(w, scan));
    expect(plan).toMatchObject({ state: "begun", needs: null, reads: { amount: "€30.00", isNew: false } });
    expect([written.is, isInInbox(w, scan)]).toEqual(["done", false]);
  });

  it.each([
    ["with the first line still there", false],
    ["with the first line deleted", true],
  ])(
    "read for one line, and linked by hand on another of the same amount, isn't filed there by a run, %s",
    async (_, isGone) => {
      const w = await handWorld([
        ["06.10.2026", "Example Garage", "€30.00"],
        ["06.10.2026", "Example Bakery", "€30.00"],
      ]);
      const scan = picture(w, "Picture", "06.10.2026\nSumme 30,00 EUR\nKartenzahlung");
      await settle(w);
      const write = w.sheets.writeCells.bind(w.sheets);
      w.sheets.writeCells = () => Promise.reject(Object.assign(new Error("Not allowed"), { status: 403 }));
      expect((await doIt(w, onLine(w, scan, 2, { isTotalRight: true }))).written.is).toBe("part");
      w.sheets.writeCells = write;
      if (isGone) gridOf(w).splice(1, 1);
      gridOf(w)[isGone ? 1 : 2]![RECEIPT] = cell("", { chipUris: [`https://drive.google.com/file/d/${scan}/view`] });
      const { name } = fileOf(w, scan);

      const { leftOut } = await runAfter(w);
      expect(fileOf(w, scan).name).toBe(name);
      expect(leftOut).toEqual([{ fileId: scan, reason: "row-outside-month" }]);
    },
  );

  it("said not to be on the line it looks like isn't offered it again, and is offered another that fits", async () => {
    const { w, scan } = await onePicture([BAKERY]);
    await doIt(w, { do: "not this line", scan, lines: [lineAt(w, OCTOBER, 2)] });
    expect([itemsNow(w).at(-1), readingOn(w, scan)]).toEqual([[NO_ROW, "open", scan], null]);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
    gridOf(w).push(bankLine(["07.10.2026", "Example Bakery", "€13.40"]));
    const { raise } = await readStep(w);
    expect(raise.map((i) => [i.key.kind, (i.holds as NamedLines).lines.map((l) => l.date)])).toEqual([
      [UNSURE, ["07.10.2026"]],
    ]);
  });
});

function stamp(w: HandWorld, id: string, properties: Record<string, string>): void {
  fileOf(w, id).properties = { ...fileOf(w, id).properties, ...properties };
}

function itemCell(w: HandWorld, column: string) {
  const { grid } = w.ports.sheet(w.tool.id).tab("Needs attention");
  return grid[1]![grid[0]!.findIndex((c) => c.text === column)]!;
}

/** October's lines with a receipt in any column, as their words. */
const placed = (w: HandWorld): string[] =>
  gridOf(w).flatMap((row) => (row.some((c) => c.chipUris.length > 0) ? [row.map((c) => c.text).join(" ")] : []));

describe("something changed since the plan", () => {
  const CHANGES: [string, (w: HandWorld, scan: string) => unknown][] = [
    ["the scan was read again", (w, scan) => stamp(w, scan, { "reading.is": otherReading(w, scan) })],
    [
      "the scan was set aside",
      (w, scan) => stamp(w, scan, { "scan.v": "1", "scan.is": "scan", "scan.personalCard": "1111" }),
    ],
    ["the scan's content is another", (w, scan) => (fileOf(w, scan).md5Checksum = "f".repeat(32))],
    ["the item was closed", (w) => (itemCell(w, "Resolved").text = "2026-11-14T10:00:00+01:00")],
    ["another item was added", (w, scan) => openItem(w, NO_ROW, scan, {}, 5)],
    ["the line's vendor", (w) => (gridOf(w)[1]![1] = cell("Example Garage"))],
    ["the line's receipt", (w) => (gridOf(w)[1]![RECEIPT] = cell("N/A"))],
    ["the line is gone", (w) => gridOf(w).splice(1, 1)],
    [
      "a line with its date and amount was put in above",
      (w) => gridOf(w).splice(1, 0, bankLine(["06.10.2026", "Example Kiosk", "€13.40"])),
    ],
  ];
  const otherReading = (w: HandWorld, scan: string) =>
    fileOf(w, scan).properties!["reading.is"]!.replace("Example Bakery", "Example Garage");

  it.each(CHANGES)("%s: the click is refused, writes nothing, and gives the plan as it is now", async (_, change) => {
    const { w, scan } = await oneScan([BAKERY]);
    const ask = onLine(w, scan);
    const plan = await planNow(w, ask);
    await change(w, scan);
    const before = everything(w);
    const { checked } = await click(w, ask, plan.ok ? plan.mark : "");
    const now = await planNow(w, ask);
    expect(checked).toMatchObject({ ok: false, plan: now });
    expect(now).not.toEqual(plan);
    if (now.ok) expect(checked).toMatchObject({ changed: true, why: BY_HAND_CHANGED });
    expect(everything(w)).toBe(before);
    expect((await logged(w)).changes).toEqual([]);
  });

  it.each([...CHANGES, ["a row was put in above", (w: HandWorld) => gridOf(w).splice(1, 0, bankLine(BOOKS))] as const])(
    "%s, between the check and the write: nothing is written either",
    async (_, change) => {
      const { w, scan } = await oneScan([BAKERY]);
      const ask = onLine(w, scan);
      const plan = await planNow(w, ask);
      let before = "";
      const between = async () => {
        await change(w, scan);
        before = everything(w);
      };
      const { written } = await click(w, ask, plan.ok ? plan.mark : "", { between });
      expect(written).toEqual({ is: "refused", why: BY_HAND_CHANGED, plan: await planNow(w, ask) });
      expect(everything(w)).toBe(before);
      expect((await logged(w)).changes).toEqual([]);
    },
  );

  it.each<[string, (w: HandWorld) => unknown]>([
    ["a row is put in above", (w) => gridOf(w).splice(1, 0, bankLine(BOOKS))],
    ["the line gets a receipt", (w) => (gridOf(w)[1]![RECEIPT] = cell("N/A"))],
    ["the line's vendor is typed over", (w) => (gridOf(w)[1]![1] = cell("Example Garage"))],
    ["somebody types in Details", (w) => (gridOf(w)[1]![DETAILS] = cell("Lunch"))],
    ["a column is put in", (w) => gridOf(w).forEach((row) => row.splice(1, 0, cell("")))],
  ])(
    "%s at any moment up to the write: the receipt is on its own line or on none, and moved only with it",
    async (_, change) => {
      const { count } = await (async () => {
        const { w, scan } = await oneScan([TIPPED]);
        const b = breaking(w, 0, "before it lands");
        const ask = onLine(w, scan, 2, { reason: { kind: "tip" } });
        const plan = await planNow(w, ask);
        await click(w, ask, plan.ok ? plan.mark : "", { ports: b.ports });
        return b;
      })();
      let refusals = 0;
      for (let at = 1; at <= count.calls; at++) {
        const { w, scan } = await oneScan([TIPPED]);
        const ask = onLine(w, scan, 2, { reason: { kind: "tip" } });
        const plan = await planNow(w, ask);
        const { ports } = breaking(w, 0, "before it lands");
        let calls = 0;
        let isIn = false;
        const watched = <T extends object>(of: T): T =>
          new Proxy(of, {
            get(target, key) {
              const value = Reflect.get(target, key) as unknown;
              if (typeof value !== "function") return value;
              return async (...args: unknown[]) => {
                // The write path's last look and its write, with only the log's row between them, are one moment here.
                const isLast = ["writeCells", "parentOf", "findSpreadsheet", "createSpreadsheet"].includes(String(key));
                if (++calls >= at && !isIn && !isLast && placed(w).length === 0) {
                  isIn = true;
                  change(w);
                }
                return (value as (...a: unknown[]) => unknown).apply(target, args);
              };
            },
          });
        const { written } = await click(w, ask, plan.ok ? plan.mark : "", {
          ports: {
            ...ports,
            openDrive: async () => watched(w.drive),
            openSheets: async (t) => (t.id === w.finance.id ? watched(w.ports.sheet(t.id)) : w.ports.sheet(t.id)),
          },
        });
        const on = placed(w);
        expect(on.length, `at call ${at}`).toBeLessThanOrEqual(1);
        expect(isInInbox(w, scan), `at call ${at}`).toBe(on.length === 0);
        if (on.length === 0) refusals++;
        // The reason is on the scan by the time the line is written, and then it says that the line isn't.
        if (written !== null)
          expect(on.length === 0 ? ["refused", "part"] : ["done"], `at call ${at}`).toContain(written.is);
        for (const line of on) expect(line, `at call ${at}`).toMatch(/Example Bakery *€16\.00/);
      }
      expect(refusals).toBeGreaterThan(5);
    },
  );
});

describe("lines that look alike", () => {
  const KIOSK: Line = ["06.10.2026", "Example Kiosk", "€13.40"];

  it.each<[string, Line[], number, number]>([
    ["the one named was deleted, so the other of its vendor has its place", [BAKERY, BAKERY], 2, 1],
    ["the one above was deleted, so the one named has another place", [BAKERY, BAKERY], 3, 1],
    ["the one named was deleted, and the other is another vendor's", [BAKERY, KIOSK], 2, 1],
    ["the other was deleted", [BAKERY, KIOSK], 2, 2],
    ["the one named was deleted, and two just like it are left", [BAKERY, BAKERY, BAKERY], 2, 1],
  ])("%s: the click is refused, and the receipt goes on none", async (_, lines, row, deleted) => {
    for (const when of ["before the click", "between the check and the write"]) {
      const { w, scan } = await oneScan(lines);
      const ask = onLine(w, scan, row);
      const plan = await planNow(w, ask);
      const take = () => gridOf(w).splice(deleted, 1);
      if (when === "before the click") take();
      const between = when === "before the click" ? undefined : take;
      const { checked, written } = await click(w, ask, plan.ok ? plan.mark : "", { ...(between ? { between } : {}) });
      expect(written === null ? checked.ok : written.is, when).toBe(written === null ? false : "refused");
      expect([chips(w), isInInbox(w, scan)], when).toEqual([[], true]);
      expect((await logged(w)).changes, when).toEqual([]);
    }
  });

  it("one whose Category was set since is no longer sure to be the one named", async () => {
    const { w, scan } = await oneScan([BAKERY, BAKERY]);
    const plan = await planNow(w, onLine(w, scan));
    gridOf(w)[1]![3] = cell("Meals");
    expect((await click(w, onLine(w, scan), plan.ok ? plan.mark : "")).checked).toMatchObject({ changed: true });
    // A line alone with its date and amount can only be itself.
    const alone = await oneScan([BAKERY]);
    const its = await planNow(alone.w, onLine(alone.w, alone.scan));
    gridOf(alone.w)[1]![3] = cell("Meals");
    expect((await click(alone.w, onLine(alone.w, alone.scan), its.ok ? its.mark : "")).written!.is).toBe("done");
  });

  it("a row put in above while the scan moves gets nothing when the receipt's name is refreshed", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    const move = w.drive.moveFile.bind(w.drive);
    w.drive.moveFile = async (...args) => {
      gridOf(w).splice(1, 0, bankLine(BOOKS));
      return move(...args);
    };
    expect((await doIt(w, onLine(w, scan))).written.is).toBe("done");
    expect(chips(w)).toEqual([[`${OCTOBER} ${BAKERY.join(" ")}`, scan]]);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });
});

describe("Not This Line", () => {
  it("settles the item and raises Receipt With No Row, and a run leaves it so", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    itemCell(w, "Label").text = "Ask Someone";
    const ask: Ask = { do: "not this line", scan, lines: [lineAt(w, OCTOBER, 2)] };
    const { plan, written } = await doIt(w, ask);
    expect(itemLines(w)[1]!.label).toBe("Ask Someone");
    expect(plan).toMatchObject({ filesTo: null, raises: "Receipt With No Row" });
    expect(itemsNow(w)).toEqual([
      [UNSURE, "closed", scan],
      [NO_ROW, "open", scan],
    ]);
    const { changes } = await logged(w);
    expect(written).toEqual({ is: "done", change: changes[0]!.id });
    expect(changes).toHaveLength(1);
    expect(itemLines(w)[1]).toMatchObject({ what: "Example Bakery, 05.10.2026, €13.40", where: "Receipts inbox" });
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
    // The admin can still change their mind.
    await doIt(w, onLine(w, scan));
    expect(decidedOn(w, scan).notLines).toBeUndefined();
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("takes both lines for Neither Line, and adds to those said before", async () => {
    const { w, scan } = await oneScan([BAKERY, BAKERY, BOOKS]);
    const line = (row: number) => lineAt(w, OCTOBER, row);
    await doIt(w, { do: "not this line", scan, lines: [line(2), line(3)] });
    await doIt(w, { do: "not this line", scan, lines: [line(4)] });
    const subject = { type: "row" as const, tab: OCTOBER, date: { year: 2026, month: 10, day: 6 }, cents: 1340 };
    expect(decidedOn(w, scan).notLines).toEqual([
      lineMark({ ...subject, place: 1 }),
      lineMark({ ...subject, place: 2 }),
      lineMark({ ...subject, date: { year: 2026, month: 10, day: 12 }, cents: 3000, place: 1 }),
    ]);
    // The item that names no line says it already, and keeps the day it has waited from.
    expect(itemsNow(w)).toEqual([
      [UNSURE, "closed", scan],
      [NO_ROW, "open", scan],
    ]);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("raises Receipt With No Row anew when the open one names a line", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    openItem(w, NO_ROW, scan, {
      holds: { as: "copy", lines: [{ tab: OCTOBER, date: "06.10.2026", cents: 1340, place: 1 }] },
    });
    await doIt(w, { do: "not this line", scan, lines: [lineAt(w, OCTOBER, 2)] });
    expect(itemsNow(w).map(([kind, state]) => [kind, state])).toEqual([
      [UNSURE, "closed"],
      [NO_ROW, "closed"],
      [NO_ROW, "open"],
    ]);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("keeps a receipt paid in cash from waiting for the bank", async () => {
    const { w, scan } = await oneScan([BAKERY], UNSURE, { paidBy: "cash" });
    await doIt(w, { do: "not this line", scan, lines: [lineAt(w, OCTOBER, 2)] });
    expect(itemLines(w)[1]).toMatchObject({ waitFrom: null, holds: { data: { why: "cash" } } });
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });
});

const aside = (scan: string, reason: AsideReason, copyOf?: CopyOf): Ask => ({
  do: "set aside",
  scan,
  reason,
  ...(copyOf ? { copyOf } : {}),
});
/** The finance sheet, cell by cell. */
const financeSheet = (w: HandWorld) => JSON.stringify(w.sheets.tabs.map((t) => [t.title, t.grid]));
const DUPLICATES = "Duplicates";

/** Another receipt, on October's first line, and the bakery's that may be a copy of it. */
async function oneFiled(name = "Filed") {
  const made = await oneScan([BAKERY, BOOKS]);
  const filed = addScan(made.w, name, { vendor: "Example Books", amount: "€30.00", date: "12.10.2026" }, {}, "Filed");
  openItem(made.w, UNSURE, filed);
  await settle(made.w);
  await doIt(made.w, onLine(made.w, filed, 3));
  return { ...made, filed, line: lineAt(made.w, OCTOBER, 3) };
}

const chipTo = (fileId: string) => cell("", { chipUris: [`https://drive.google.com/file/d/${fileId}/view`] });

/** A file in this folder that never was in an inbox, on October's line in this row, 1-based; its file ID. */
function linked(w: HandWorld, row: number, folder: readonly string[]): string {
  const { id } = w.drive.putFile(w.drive.addPath(folder), "Not a scan.pdf", Buffer.from("Not a scan"));
  gridOf(w)[row - 1]![RECEIPT] = chipTo(id);
  return id;
}
/** Where a bank line's receipt can lie that didn't come in through an open year's receipts inbox. */
const ELSEWHERE: [string, readonly string[]][] = [
  ["in its month's folder, as an Amazon invoice is", OCTOBERS_FOLDER],
  ["in another folder, linked by hand", ["Somewhere else"]],
  ["in a finished year's folder", ["2025 Demo Finances", "Demo test", "(12) December 2025 Receipts"]],
];

describe("a copy of a receipt that never was in the receipts inbox (#728)", () => {
  /** The bakery's copy, and the original on the books' line. */
  async function original(folder: readonly string[]) {
    const { w, scan } = await oneScan([BAKERY, BOOKS]);
    const kept = linked(w, 3, folder);
    return { w, scan, kept, ask: aside(scan, "copy", lineAt(w, OCTOBER, 3)) };
  }

  it.each(ELSEWHERE)("%s, is set aside, and its log says of which file", async (_, folder) => {
    const { w, scan, kept, ask } = await original(folder);
    const was = [financeSheet(w), JSON.stringify(fileOf(w, kept))];
    const { written } = await doIt(w, ask);
    expect([folderOf(w, scan), decidedOn(w, scan), itemsNow(w)]).toEqual([
      DUPLICATES,
      { duplicateOf: kept },
      [[UNSURE, "closed", scan]],
    ]);
    const { changes } = await logged(w);
    expect(changes.map((c) => c.id)).toEqual([written.is === "done" && written.change]);
    const [says, ...more] = changes[0]!.rows.filter((r) => r.column === "scan.duplicateOf");
    expect([says!.newValue, more]).toEqual([kept, []]);
    // What it is a copy of is only read, and so is its folder.
    expect([financeSheet(w), JSON.stringify(fileOf(w, kept))]).toEqual(was);
    expect(w.drive.moves.map((m) => m.fileId)).toEqual([scan]);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it.each(ELSEWHERE)("%s, is refused once that file is in the trash, with nothing written", async (_, folder) => {
    const { w, scan, kept, ask } = await original(folder);
    const plan = await planNow(w, ask);
    // Else the first copy's folder would be made before the last look at the file.
    w.drive.addPath(besideInbox(w, DUPLICATES));
    const { written } = await click(w, ask, plan.ok ? plan.mark : "", { between: () => void w.drive.trash.add(kept) });
    expect(written).toMatchObject({ is: "refused", why: BY_HAND_CHANGED });
    expect(await planNow(w, ask)).toEqual({ ok: false, why: BY_HAND_SAYS.keptFileGone });
    expect([isInInbox(w, scan), itemsNow(w), (await logged(w)).changes]).toEqual([true, [[UNSURE, "open", scan]], []]);
  });

  // Else two receipts could each be left out as the other's copy.
  it("is refused, with nothing written, when that file was set aside itself, as a copy of this one or not", async () => {
    const lastYears = ELSEWHERE.at(-1)![1];
    const [aCopy, discarded] = [
      (scan: string) => ({ "scan.duplicateOf": scan }),
      { "scan.discarded": "Not a receipt" },
    ];
    for (const [folder, marks] of [
      [lastYears, aCopy],
      [lastYears, () => discarded],
      // In an open year's folder, with marks that a load can't take for one decision.
      [besideInbox(await handWorld([]), "Personal cards"), (scan: string) => ({ ...aCopy(scan), ...discarded })],
    ] as const) {
      const { w, scan, kept, ask } = await original(folder);
      stamp(w, kept, { "scan.v": "1", ...marks(scan) });
      const before = everything(w);
      expect((await click(w, ask, "")).checked).toMatchObject({ ok: false, why: BY_HAND_SAYS.keptGone });
      expect(everything(w)).toBe(before);
    }
  });

  it("is refused too when a file of a finished year was set aside just before the move, or a newer version saved it", async () => {
    const { w, scan, kept, ask } = await original(ELSEWHERE.at(-1)![1]);
    const plan = await planNow(w, ask);
    w.drive.addPath(besideInbox(w, DUPLICATES));
    const between = () => stamp(w, kept, { "scan.v": "1", "scan.duplicateOf": scan });
    const { written } = await click(w, ask, plan.ok ? plan.mark : "", { between });
    expect(written).toMatchObject({ is: "refused", why: BY_HAND_CHANGED });
    expect([isInInbox(w, scan), decidedOn(w, scan), (await logged(w)).changes]).toEqual([true, {}, []]);
    stamp(w, kept, { "scan.v": "2" });
    expect(await planNow(w, ask)).toEqual({ ok: false, why: LATER_VERSION });
  });

  it("clicked twice does it once", async () => {
    const { w, ask } = await original(OCTOBERS_FOLDER);
    const { plan } = await doIt(w, ask);
    const after = everything(w);
    expect((await click(w, ask, plan.mark)).written).toEqual({ is: "done", change: null });
    expect(everything(w)).toBe(after);
  });
});

describe("setting a receipt aside", () => {
  it.each<[AsideReason, string, string, object]>([
    ["not-a-receipt", "Not business", "Not a receipt", { discarded: "Not a receipt" }],
    ["not-ours", "Not business", "The program didn't pay", { discarded: "The program didn't pay" }],
  ])("as %s moves its file, stores why and closes its item, in one Change", async (reason, folder, words, stored) => {
    const { w, scan } = await oneScan([BAKERY]);
    const sheet = financeSheet(w);
    const files = w.drive.files.filter((f) => !f.name.startsWith("Log ")).length;
    const { written } = await doIt(w, aside(scan, reason));
    expect([folderOf(w, scan), fileOf(w, scan).name, decidedOn(w, scan)]).toEqual([folder, "Scan 0001.pdf", stored]);
    expect(itemsNow(w)).toEqual([[UNSURE, "closed", scan]]);
    const { changes, runs } = await logged(w);
    expect([changes.length, runs.map((r) => r.kind)]).toEqual([1, ["single action"]]);
    expect(written).toEqual({ is: "done", change: changes[0]!.id });
    expect(changes[0]!.why).toBe(`The admin set a receipt aside: ${words}`);
    expect(new Set(changes[0]!.rows.map((r) => r.kind))).toContain("folder made");
    expect(itemLines(w)[0]).toMatchObject({ how: "The admin set it aside", change: changes[0]!.id });
    // Nothing is deleted, and the finance sheet is the same.
    expect(w.drive.files.filter((f) => !f.name.startsWith("Log "))).toHaveLength(files);
    expect(financeSheet(w)).toBe(sheet);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it.each<[string, { read?: object; says?: string }, string, object]>([
    ["a personal card on the list", { read: { card: "1111" } }, "Personal cards", { personalCard: "1111" }],
    ["one on the list, in its text alone", { says: "Karte ****1111" }, "Personal cards", { personalCard: "1111" }],
    // It may be the program's own, or misread.
    ["a card that isn't on it", { read: { card: "2222" } }, "Not business", { discarded: "The program didn't pay" }],
    ["another in its text", { says: "Karte ****2222" }, "Not business", { discarded: "The program didn't pay" }],
    ["two on it", { says: "****1111\n****3333" }, "Not business", { discarded: "The program didn't pay" }],
    ["no card", {}, "Not business", { discarded: "The program didn't pay" }],
  ])("that the program didn't pay, with %s, asks for no card number", async (_, { read, says }, folder, stored) => {
    const made = says ? await onePicture([BAKERY], `${TILL}\n${says}`) : await oneScan([BAKERY], UNSURE, read);
    const { w, scan } = made;
    w.program = { ...w.program, personalCards: ["1111", "3333"] };
    expect((await doIt(w, aside(scan, "not-ours"))).written.is).toBe("done");
    expect([folderOf(w, scan), decidedOn(w, scan)]).toEqual([folder, stored]);
    expect(JSON.stringify((await logged(w)).changes.map((c) => c.why))).not.toMatch(/\d{4}/);
  });

  it("whose PDF can't be fetched to look for a personal card is refused, and nothing is written", async () => {
    const { w, scan } = await onePicture([BAKERY]);
    w.program = { ...w.program, personalCards: ["1111"] };
    say(w, scan, TILL);
    for (const path of [...w.ports.disk.files.keys()]) w.ports.disk.files.delete(path);
    w.drive.download = () => Promise.reject(new Error("Google is down"));
    expect(await planNow(w, aside(scan, "not-ours"))).toEqual({ ok: false, why: BY_HAND_SAYS.notFetched });
    expect(await planNow(w, aside(scan, "not-a-receipt"))).toMatchObject({ ok: true });
  });

  it("as a copy names the receipt on the line it copies, and files nothing", async () => {
    // Two files of one name are told apart too.
    for (const name of ["Filed", "Scan 0001"]) {
      const { w, scan, filed, line } = await oneFiled(name);
      const [sheet, before] = [financeSheet(w), JSON.stringify(fileOf(w, filed))];
      await doIt(w, aside(scan, "copy", line));
      expect([folderOf(w, scan), decidedOn(w, scan)]).toEqual([DUPLICATES, { duplicateOf: filed }]);
      expect([financeSheet(w), JSON.stringify(fileOf(w, filed))]).toEqual([sheet, before]);
      expect(await runAfter(w)).toEqual(NOTHING_LEFT);
    }
  });

  it("as a copy of a receipt that waits names that one, also when both have one name, and it stays on the list", async () => {
    for (const name of ["Other", "Scan 0001"]) {
      const { w, scan } = await oneScan([]);
      const other = addScan(w, name, {}, {}, "Other");
      openItem(w, NO_ROW, other);
      await settle(w);
      await doIt(w, aside(scan, "copy", { scan: other }));
      expect(decidedOn(w, scan)).toEqual({ duplicateOf: other });
      expect([isInInbox(w, other), decidedOn(w, other), openNow(w).map((o) => o.fileId)]).toEqual([true, {}, [other]]);
    }
  });

  it("as a copy of a receipt whose line has the PDF of its two pages names its first page", async () => {
    const { w, first } = await twoPages([BAKERY]);
    await doIt(w, onLine(w, first));
    const scan = addScan(w, "Again");
    openItem(w, UNSURE, scan);
    await settle(w);
    await doIt(w, aside(scan, "copy", lineAt(w, OCTOBER, 2)));
    expect(decidedOn(w, scan)).toEqual({ duplicateOf: first });
  });

  it("that others are copies of can be a copy itself: theirs stay as they are, and stay out", async () => {
    const { w, scan, filed, line } = await oneFiled();
    const third = addScan(w, "Third", {}, { duplicateOf: scan });
    await settle(w);
    await doIt(w, aside(scan, "copy", line));
    expect([decidedOn(w, scan), decidedOn(w, third)]).toEqual([{ duplicateOf: filed }, { duplicateOf: scan }]);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("as a copy is refused, with nothing written, when what it copies can't be named", async () => {
    const { w, scan, line } = await oneFiled();
    const copied = addScan(w, "A copy", {}, { duplicateOf: scan });
    await settle(w);
    gridOf(w).push(
      bankLine(["20.10.2026", "Example Trams", "€3.00"]),
      bankLine(TIPPED),
      bankLine(["21.10.2026", "X", "€1.00"]),
      bankLine(["22.10.2026", "Y", "€2.22"]),
    );
    const trashed = linked(w, 4, OCTOBERS_FOLDER);
    w.drive.trash.add(trashed);
    gridOf(w)[4]![RECEIPT] = cell("N/A");
    // It was itself set aside, and then somebody linked it.
    gridOf(w)[6]![RECEIPT] = chipTo(copied);
    const before = everything(w);
    for (const [copyOf, why] of [
      [undefined, BY_HAND_SAYS.copyOfWhat],
      [{ scan }, BY_HAND_SAYS.keptGone],
      [{ scan: copied }, BY_HAND_SAYS.keptGone],
      [{ scan: "no-such-file" }, BY_HAND_SAYS.keptGone],
      [{ ...line, key: "gone" }, BY_HAND_SAYS.keptGone],
      [lineAt(w, OCTOBER, 4), BY_HAND_SAYS.keptFileGone],
      [lineAt(w, OCTOBER, 5), BY_HAND_SAYS.keptGone],
      [lineAt(w, OCTOBER, 6), BY_HAND_SAYS.keptGone],
      [lineAt(w, OCTOBER, 7), BY_HAND_SAYS.keptGone],
    ] as const) {
      expect((await click(w, aside(scan, "copy", copyOf), "")).checked, why).toMatchObject({ ok: false, why });
    }
    expect(everything(w)).toBe(before);
  });

  it("as a copy of a line whose file a newer version saved says to update, not that it never came in", async () => {
    const { w, scan, filed, line } = await oneFiled();
    stamp(w, filed, { "scan.v": "2" });
    const { checked } = await click(w, aside(scan, "copy", line), "");
    expect(checked).toMatchObject({ ok: false, why: LATER_VERSION });
  });

  it("sends a receipt of two pages as one, its first page last, so that a stop between them leaves it open and whole", async () => {
    const { w, first, page } = await twoPages([BAKERY]);
    w.drive.failMove = first;
    const stopped = await doIt(w, aside(first, "not-a-receipt"));
    expect(stopped.written).toMatchObject({
      is: "part",
      left: [
        "It isn't known whether all of its pages are out of the receipts inbox.",
        "Its item on the Needs attention tab is still open.",
        "Do it again to finish.",
      ],
    });
    expect([folderOf(w, page), isInInbox(w, first), itemsNow(w)]).toEqual([
      "Not business",
      true,
      [[UNSURE, "open", first]],
    ]);
    const { manifest, notes } = await storeOn(w, w.ports).load();
    expect([openReceipts(manifest).map((r) => r.pages.map((p) => p.fileId)), notes]).toEqual([[[first, page]], []]);

    w.drive.failMove = null;
    // The admin may give another reason now: both pages end with that one.
    const other = addScan(w, "Other");
    await settle(w);
    await doIt(w, aside(first, "copy", { scan: other }));
    expect([first, page].map((id) => [folderOf(w, id), Object.keys(decidedOn(w, id)).sort()])).toEqual([
      [DUPLICATES, ["duplicateOf", "pages"]],
      [DUPLICATES, ["duplicateOf", "partOf"]],
    ]);
  });

  it.each<[AsideReason, string[]]>([
    // The folder has the first one's by then.
    ["not-a-receipt", ["Page 1 (2).pdf", "Page 2 (2).pdf"]],
    ["copy", ["Page 1.pdf", "Page 2.pdf"]],
  ])(
    "as %s keeps each file's own name in Drive, though another receipt's files have the same",
    async (reason, second) => {
      const w = await handWorld([BAKERY]);
      const [a, b] = ["A", "B"].map((of) => {
        const first = addScan(w, "Page 1", {}, { pages: 2 }, `${of} 1`);
        return [first, addScan(w, "Page 2", {}, { partOf: { fileId: first, place: 2 } }, `${of} 2`)] as const;
      }) as [readonly [string, string], readonly [string, string]];
      await settle(w);
      const names = (of: readonly string[]) => of.map((id) => fileOf(w, id).name);
      const own = ["Page 1.pdf", "Page 2.pdf"];

      await doIt(w, aside(a[0], reason, reason === "copy" ? { scan: b[0] } : undefined));
      expect([names(a), names(b)]).toEqual([own, own]);
      // By its file ID, whatever the names are, and the original is still the open one.
      if (reason === "copy") expect(a.map((id) => decidedOn(w, id).duplicateOf)).toEqual([b[0], b[0]]);
      const { manifest } = await storeOn(w, w.ports).load();
      expect(openReceipts(manifest).map((r) => r.pages.map((p) => p.fileId))).toEqual([b]);

      await doIt(w, aside(b[0], "not-a-receipt"));
      expect([names(a), names(b)]).toEqual([own, second]);
      for (const { name } of w.drive.files) for (const id of [...a, ...b]) expect(name).not.toContain(id);
    },
  );

  it("clicked twice does it once, and another reason is refused", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    const { plan } = await doIt(w, aside(scan, "not-a-receipt"));
    const after = everything(w);
    expect((await click(w, aside(scan, "not-a-receipt"), plan.mark)).written).toEqual({ is: "done", change: null });
    expect(await planNow(w, aside(scan, "not-ours"))).toEqual({ ok: false, why: BY_HAND_SAYS.setAside });
    expect(everything(w)).toBe(after);
  });

  it("takes the name of its file, with a number when the folder has one of that name", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    w.drive.putFile(w.drive.addPath(besideInbox(w, "Not business")), "Scan 0001.pdf", Buffer.from("Another"));
    await doIt(w, aside(scan, "not-a-receipt"));
    expect(fileOf(w, scan).name).toBe("Scan 0001 (2).pdf");
  });

  it.each<[string, (w: HandWorld, scan: string) => unknown, boolean]>([
    ["its content", (w, scan) => (fileOf(w, scan).md5Checksum = "0123456789abcdef0123456789abcdef"), true],
    ["what the other Mac decided about it", (w, scan) => stamp(w, scan, { "scan.discarded": "Private" }), false],
    ["its item", (w, scan) => openItem(w, NO_ROW, scan, {}, 1), true],
    [
      "its folder",
      (w, scan) => {
        const folderId = w.drive.addPath(besideInbox(w, "Somewhere"));
        Object.assign(fileOf(w, scan), { folderId, parents: [folderId] });
      },
      false,
    ],
  ])(
    "is refused once %s changed since the page, or since the check, with no row in the log",
    async (_, change, isMark) => {
      const { w, scan } = await oneScan([BAKERY]);
      const ask = aside(scan, "not-a-receipt");
      const plan = await planNow(w, ask);
      const mark = plan.ok ? plan.mark : "";
      w.drive.addPath(besideInbox(w, "Not business"));
      const between = await click(w, ask, mark, { between: () => change(w, scan) });
      expect(between.written).toMatchObject({ is: "refused" });
      expect((await click(w, ask, mark)).checked).toMatchObject({ ok: false, changed: isMark });
      expect([itemsNow(w)[0], (await logged(w)).changes]).toEqual([[UNSURE, "open", scan], []]);
    },
  );

  it("makes no folder while the lock is held, or once the one above is gone, and writes nothing", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    const ask = aside(scan, "not-a-receipt");
    const before = everything(w);
    w.isLocked = true;
    expect((await doIt(w, ask)).written).toEqual({ is: "locked", why: "A run is going" });
    w.isLocked = false;
    const plan = await planNow(w, ask);
    const above = w.drive.folders.find((f) => f.name === "Demo test")!;
    const { written } = await click(w, ask, plan.ok ? plan.mark : "", { between: () => (above.name = "Renamed") });
    const why = 'Google Drive has no folder "Demo test" for the folder "Not business" to go in. Tell support.';
    expect(written).toEqual({ is: "refused", why, plan: { ok: false, why } });
    expect([everything(w), (await logged(w)).changes]).toEqual([before, []]);
  });
});

describe("two finance sheets", () => {
  const JANUARY = "(1) January 2027";
  const KIOSK: Line = ["04.01.2027", "Example Kiosk", "€5.00"];

  async function twoYears() {
    const w = await handWorld([BAKERY]);
    const sheet = { id: "demo-sheet-2027", isProduction: false, label: "2027's test copy" };
    await w.ports.sheet(sheet.id).addMonth(JANUARY, [bankLine(KIOSK)]);
    w.sheetsOf.push({ year: 2027, sheet });
    w.drive.addPath(receiptsInboxPath(w.program, resolveDriveTarget(w.program, {}), 2027));
    // Scanned in December, booked in January.
    const scan = addScan(w, "Scan 0001", { vendor: "Example Kiosk", amount: "€5.00", date: "30.12.2026" });
    openItem(w, NO_ROW, scan);
    await settle(w);
    const line = lineAt(w, JANUARY, 2, w.sheetsOf[1]);
    // As the app opens them once two are open.
    w.joined = async (ports) =>
      joinSheets(
        await Promise.all(w.sheetsOf.map(async (y) => ({ year: y.year, sheets: await ports.openSheets(y.sheet) }))),
      );
    return { w, scan, line, january: () => w.ports.sheet(sheet.id).tab(JANUARY).grid };
  }

  it("file a December scan on January's line, in 2027's sheet and folder, and undo puts it back in 2026's inbox", async () => {
    const { w, scan, line, january } = await twoYears();
    const { plan, written } = await doIt(w, { do: "file", scan, line });
    expect([line.year, written.is]).toEqual([2027, "done"]);
    expect(plan.filesTo).toBe("Files to: Example Kiosk, 04.01.2027, €5.00, January");
    expect(january()[1]![RECEIPT]!.chipUris[0]).toContain(scan);
    expect(folderOf(w, scan)).toBe("(1) January 2027 Receipts");
    expect(await planNow(w, { do: "file", scan, line })).toMatchObject({ state: "done" });
    await undoOf(w, written.is === "done" ? written.change! : "", scan);
    expect(january()[1]![RECEIPT]!.chipUris).toEqual([]);
    expect([isInInbox(w, scan), itemsNow(w)]).toEqual([true, [[NO_ROW, "open", scan]]]);
  });

  it("make no folder for a year that has none, and write nothing", async () => {
    const { w, scan, line, january } = await twoYears();
    const [year] = receiptsInboxPath(w.program, resolveDriveTarget(w.program, {}), 2027);
    const next = w.drive.folders.find((f) => f.name === year)!;
    w.drive.folders = w.drive.folders.filter((f) => f.id !== next.id && f.parentId !== next.id);
    const before = w.drive.folders.length;
    const { written } = await doIt(w, { do: "file", scan, line });
    const why = `Google Drive has no folder "${year}" for the month's folder to go in. Tell support.`;
    expect(written).toEqual({ is: "refused", why, plan: { ok: false, why } });
    expect([w.drive.folders.length, january()[1]![RECEIPT]!.chipUris, isInInbox(w, scan)]).toEqual([before, [], true]);
  });

  /** The receipt on January's line, in 2027's folder, and its copy on two pages in 2026's inbox. */
  async function copyAcross() {
    const { w, scan: filed, line } = await twoYears();
    await doIt(w, { do: "file", scan: filed, line });
    const first = addScan(w, "Page 1", {}, { pages: 2 });
    const page = addScan(w, "Page 2", {}, { partOf: { fileId: first, place: 2 } });
    openItem(w, UNSURE, first);
    await settle(w);
    const ask = aside(first, "copy", line);
    const plan = await planNow(w, ask);
    return { w, filed, first, page, ask, mark: plan.ok ? plan.mark : plan.why };
  }

  it("let a copy of two pages name the other year's receipt, and the same click finishes one that stopped", async () => {
    const { w, filed, first, page, ask, mark } = await copyAcross();
    w.drive.failMove = first;
    expect((await click(w, ask, mark)).written).toMatchObject({ is: "part" });
    expect([folderOf(w, page), isInInbox(w, first)]).toEqual([DUPLICATES, true]);
    w.drive.failMove = null;
    expect((await click(w, ask, mark)).written).toMatchObject({ is: "done" });
    expect([first, page].map((id) => [folderOf(w, id), decidedOn(w, id).duplicateOf])).toEqual([
      [DUPLICATES, filed],
      [DUPLICATES, filed],
    ]);
    expect([folderOf(w, filed), decidedOn(w, filed), openNow(w)]).toEqual(["(1) January 2027 Receipts", {}, []]);
  });

  it("refuse a copy when the other year's receipt changed since the check, with nothing written", async () => {
    const { w, filed, first, ask, mark } = await copyAcross();
    const before = (await logged(w)).changes.length;
    w.drive.addPath(besideInbox(w, DUPLICATES));
    const { written } = await click(w, ask, mark, {
      between: () => stamp(w, filed, { "scan.discarded": "Private" }),
    });
    expect(written).toMatchObject({ is: "refused", why: BY_HAND_CHANGED });
    expect([isInInbox(w, first), (await logged(w)).changes.length]).toEqual([true, before]);
  });

  it("know a line by its sheet's year too", async () => {
    const { w, scan, line } = await twoYears();
    expect(await planNow(w, { do: "file", scan, line: { ...line, year: 2026 } })).toEqual({
      ok: false,
      why: BY_HAND_SAYS.lineGone,
    });
  });
});

describe("two folders of one month (#683)", () => {
  const KIOSK: Line = ["20.10.2026", "Example Kiosk", "€5.00"];
  const octobers = (w: HandWorld) => w.drive.folders.filter((f) => f.name === "(10) October 2026 Receipts");
  const liesIn = (w: HandWorld, id: string) => fileOf(w, id).folderId;

  /** Two Macs each file October's first receipt while Drive's search shows neither the other's folder. */
  async function twoMacs() {
    const w = await handWorld([BAKERY, BOOKS, KIOSK]);
    const mine = addScan(w, "Mine");
    const theirs = addScan(w, "Theirs", { vendor: "Example Books", amount: "€30.00" });
    const next = addScan(w, "Next", { vendor: "Example Kiosk", amount: "€5.00", date: "20.10.2026" });
    for (const scan of [mine, theirs, next]) openItem(w, UNSURE, scan);
    await settle(w);
    w.drive.isSearchLate = true;
    const filed = [(await doIt(w, onLine(w, mine, 2))).written];
    // The other Mac knows nothing of the folder that this one made.
    w.folders = new GivenIds();
    filed.push((await doIt(w, onLine(w, theirs, 3))).written);
    w.drive.isSearchLate = false;
    w.drive.unlisted.clear();
    const [older, newer] = octobers(w).map((f) => f.id);
    expect([liesIn(w, mine), liesIn(w, theirs)]).toEqual([older, newer]);
    return { w, mine, theirs, next, older, newer, changes: filed.map((f) => (f.is === "done" ? f.change! : "")) };
  }

  it("each Mac's next filing goes into the older one, and what is in either is still filed", async () => {
    for (const isAnotherMac of [false, true]) {
      const { w, mine, theirs, next, older } = await twoMacs();
      if (isAnotherMac) w.folders = new GivenIds();
      const { written } = await doIt(w, onLine(w, next, 4));
      expect([written.is, liesIn(w, next), octobers(w).length]).toEqual(["done", older, 2]);
      for (const [scan, row] of [[mine, 2] as const, [theirs, 3] as const])
        expect(await planNow(w, onLine(w, scan, row))).toMatchObject({ state: "done" });
      const { manifest, notes } = await storeOn(w, w.ports).load();
      expect(manifest.entries.map((e) => [e.fileId, e.status]).sort()).toEqual(
        [mine, theirs, next].map((id) => [id, "filed"]).sort(),
      );
      expect(notes).toEqual([]);
      expect(await runAfter(w)).toEqual(NOTHING_LEFT);
    }
  });

  it("undo takes a filing out of either, and it can be filed again", async () => {
    const { w, mine, theirs, older, changes } = await twoMacs();
    for (const [i, scan] of [mine, theirs].entries()) {
      await undoOf(w, changes[i]!, scan);
      expect([isInInbox(w, scan), gridOf(w)[i + 1]![RECEIPT]!.chipUris]).toEqual([true, []]);
      expect((await doIt(w, onLine(w, scan, i + 2))).written.is).toBe("done");
      expect(liesIn(w, scan)).toBe(older);
    }
  });

  it("a receipt whose content is in the newer one is still refused as a copy", async () => {
    const { w, next, newer } = await twoMacs();
    w.drive.putFile(newer!, "By hand.pdf", Buffer.from("Next"));
    expect((await doIt(w, onLine(w, next, 4))).written).toMatchObject({ is: "refused", why: BY_HAND_SAYS.sameContent });
  });

  it("a receipt of two pages goes into the older one whole, and undo takes it back", async () => {
    const { w, first, page } = await twoPages([BAKERY]);
    const path = ["2026 Demo Finances", "Demo test", "(10) October 2026 Receipts"];
    const older = w.drive.addPath(path);
    const { parentId, name } = w.drive.folders.find((f) => f.id === older)!;
    await w.drive.createFolder(parentId, name);
    const { written } = await doIt(w, onLine(w, first));
    const [[, combined]] = chips(w) as [[string, string]];
    expect([first, page, combined].map((id) => liesIn(w, id))).toEqual([older, older, older]);
    await undoOf(w, written.is === "done" ? written.change! : "", first);
    expect([first, page].map((id) => isInInbox(w, id))).toEqual([true, true]);
  });
});

describe("two folders of one name for receipts that are set aside", () => {
  const liesIn = (w: HandWorld, id: string) => fileOf(w, id).folderId;

  it("two Macs made one each: the year loads, the next goes into the older one, and undo works from either", async () => {
    const w = await handWorld([BAKERY]);
    const [mine, theirs, next] = ["Mine", "Theirs", "Next"].map((name) => addScan(w, name)) as [string, string, string];
    for (const scan of [mine, theirs, next]) openItem(w, UNSURE, scan);
    await settle(w);
    const setAside = async (scan: string) => {
      const { written } = await doIt(w, aside(scan, "not-a-receipt"));
      expect(written.is).toBe("done");
      return written.is === "done" ? written.change! : "";
    };
    w.drive.isSearchLate = true;
    const changes = [[mine, await setAside(mine)] as const];
    // The other Mac knows nothing of the folder that this one made.
    w.folders = new GivenIds();
    changes.push([theirs, await setAside(theirs)]);
    w.drive.isSearchLate = false;
    caughtUp(w);
    const [older, newer] = w.drive.folders.filter((f) => f.name === "Not business").map((f) => f.id);
    expect([liesIn(w, mine), liesIn(w, theirs)]).toEqual([older, newer]);

    const { manifest, notes } = await storeOn(w, w.ports).load();
    expect([manifest.entries.filter((e) => e.discarded).map((e) => e.fileId), notes]).toEqual([[mine, theirs], []]);
    await setAside(next);
    expect(liesIn(w, next)).toBe(older);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
    for (const [scan, change] of changes) {
      await undoOf(w, change, scan);
      expect(isInInbox(w, scan)).toBe(true);
    }
  });

  it.each<[string, AsideReason]>([
    ["Not business", "not-a-receipt"],
    ["Personal cards", "not-ours"],
    [DUPLICATES, "copy"],
  ])("%s: a stopped click is finished once the older one shows, and names count in both", async (name, reason) => {
    const { w, first, page } = await twoPages([BAKERY], { card: "1111" });
    w.program = { ...w.program, personalCards: ["1111"] };
    const other = addScan(w, "Other");
    await settle(w);
    const [older, newer] = await twoFolders(w, besideInbox(w, name));
    w.drive.putFile(newer, "Page 1.pdf", Buffer.from("Another"));
    const ask = aside(first, reason, reason === "copy" ? { scan: other } : undefined);
    w.drive.failMove = first;
    expect((await doIt(w, ask)).written.is).toBe("part");
    w.drive.failMove = null;
    caughtUp(w);
    expect((await doIt(w, ask)).written.is).toBe("done");
    expect([page, first].map((id) => [liesIn(w, id), fileOf(w, id).name])).toEqual([
      [newer, "Page 2.pdf"],
      [older, "Page 1 (2).pdf"],
    ]);
    const { manifest } = await storeOn(w, w.ports).load();
    expect(openReceipts(manifest).map((r) => r.entry.fileId)).toEqual([other]);
  });
});

describe("what it costs and says", () => {
  it("one look plans every receipt on every line, with no call to Google", async () => {
    const w = await handWorld([BAKERY, BOOKS]);
    const scans = Array.from({ length: 5 }, (_, i) => addScan(w, `Scan ${i}`));
    const first = addScan(w, "Page 1", {}, { pages: 2 });
    addScan(w, "Page 2", {}, { partOf: { fileId: first, place: 2 } });
    await settle(w);
    const { ports, count } = breaking(w, 0, "before it lands");
    const look = await lookByHand(ports, onOf(w, ports));
    const { byName } = count;
    expect(byName).toEqual({
      "drive.findFolder": byName["drive.findFolder"],
      // The months, and the three for receipts that are set aside.
      "drive.findFolders": 12 + 3,
      "drive.listFiles": expect.any(Number) as number,
      // For the receipt of two pages.
      "drive.findAnywhereByAppProperty": 1,
      "sheet.listTabs": 1,
      "sheet.readTabs": 1,
      "tool.readCells": 1,
    });
    expect(byName["drive.listFiles"]).toBeLessThanOrEqual(16);
    const calls = count.calls;
    for (const scan of [...scans, first])
      for (const row of [2, 3]) expect((await planByHand(look, onLine(w, scan, row))).ok).toBe(true);
    expect(count.calls).toBe(calls);
  });

  it("a click asks Google 41 times, 14 of them reads of a spreadsheet, of which Google allows 60 a minute", async () => {
    const { w, scan } = await onePicture([BAKERY, BOOKS]);
    // Every folder a year has.
    for (const [, path] of folderPaths(w)) w.drive.addPath(path);
    const plan = await planNow(w, onLine(w, scan));
    const { ports, count } = breaking(w, 0, "before it lands");
    expect((await click(w, onLine(w, scan), plan.ok ? plan.mark : "", { ports })).written!.is).toBe("done");
    const reads = Object.entries(count.byName).filter(([name]) => /^(sheet|tool|log)\.(list|read|contents)/.test(name));
    expect([count.calls, reads.reduce((sum, [, n]) => sum + n, 0), count.byName]).toEqual([
      41,
      14,
      {
        // The way to the inbox, once by the scan store and once by the filing.
        "drive.findFolder": 6,
        // The month's folder, by the filing alone.
        "drive.findFolders": 1,
        // The inbox twice, and the month's folder.
        "drive.listFiles": 3,
        "drive.getFile": 5,
        "drive.setProperties": 1,
        "drive.moveFile": 1,
        "sheet.listTabs": 2,
        "sheet.readTabs": 1,
        // Before anything is written; around the line's write three times, and around the chip's new name twice.
        "sheet.readCells": 6,
        "sheet.writeCells": 2,
        "tool.listTabs": 1,
        "tool.readCells": 3,
        "tool.batchUpdate": 1,
        "drive.parentOf": 1,
        "drive.findSpreadsheet": 1,
        "log.contents": 1,
        "log.batchUpdate": 5,
      },
    ]);
  });

  it("no sentence holds a row number, a card's digits or a bank identifier", async () => {
    const { w, scan } = await oneScan([["06.10.2026", "Shop 1111 DE00123456781234567890", "€13.40"]], UNSURE, {
      card: "1111",
    });
    const plan = await planNow(w, onLine(w, scan));
    expect(JSON.stringify(plan.ok && plan.filesTo)).toBe('"Files to: Shop … …, 06.10.2026, €13.40, October"');
    for (const sentence of [BY_HAND_CHANGED, ...Object.values(BY_HAND_SAYS)])
      expect(sentence).not.toMatch(/\d|\brow\b/);
    const { written } = await doIt(w, onLine(w, scan));
    expect(written.is).toBe("done");
    for (const change of (await logged(w)).changes) expect(change.why).not.toMatch(/1111|\brow\b/);
  });
});

describe("undo", () => {
  /** What a person sees: the lines, the items' states, and where each scan is with what was decided about it. */
  const state = (w: HandWorld, ...scans: string[]) => ({
    lines: gridOf(w).map((r) => r.map((c) => [c.text, c.chipUris])),
    scans: scans.map((id) => [
      isInInbox(w, id),
      decidedOn(w, id),
      readStored(fileOf(w, id).properties!).stored.reading,
    ]),
  });

  it.each<[string, () => Promise<{ w: HandWorld; ask: Ask; scans: string[]; raised: number }>]>([
    [
      "a filing with a tip, after text in Details",
      async () => {
        const { w, scan } = await oneScan([TIPPED]);
        gridOf(w)[1]![DETAILS] = cell("Lunch");
        return { w, ask: onLine(w, scan, 2, { reason: { kind: "tip" } }), scans: [scan], raised: 0 };
      },
    ],
    [
      "a filing of two pages",
      async () => {
        const { w, first, page } = await twoPages([BAKERY]);
        return { w, ask: onLine(w, first), scans: [first, page], raised: 0 };
      },
    ],
    [
      "Not This Line",
      async () => {
        const { w, scan } = await oneScan([BAKERY]);
        return { w, ask: { do: "not this line", scan, lines: [lineAt(w, OCTOBER, 2)] }, scans: [scan], raised: 1 };
      },
    ],
    [
      "Not a Receipt",
      async () => {
        const { w, scan } = await oneScan([BAKERY]);
        return { w, ask: aside(scan, "not-a-receipt"), scans: [scan], raised: 0 };
      },
    ],
    [
      "a personal card's receipt set aside",
      async () => {
        const { w, scan } = await oneScan([BAKERY], 6, { card: "1111" });
        w.program = { ...w.program, personalCards: ["1111"] };
        return { w, ask: aside(scan, "not-ours"), scans: [scan], raised: 0 };
      },
    ],
    [
      "A Copy of two pages",
      async () => {
        const { w, first, page } = await twoPages([BAKERY, BOOKS]);
        const filed = addScan(w, "Filed", { vendor: "Example Books", amount: "€30.00", date: "12.10.2026" });
        await settle(w);
        await doIt(w, onLine(w, filed, 3));
        return {
          w,
          ask: aside(first, "copy", lineAt(w, OCTOBER, 3)),
          scans: [first, page, filed],
          raised: 0,
        };
      },
    ],
    ...ELSEWHERE.map(
      ([where, folder]): [string, () => Promise<{ w: HandWorld; ask: Ask; scans: string[]; raised: 0 }>] => [
        `A Copy of a receipt ${where}`,
        async () => {
          const { w, scan } = await oneScan([BAKERY, BOOKS]);
          const kept = linked(w, 3, folder);
          return { w, ask: aside(scan, "copy", lineAt(w, OCTOBER, 3)), scans: [scan, kept], raised: 0 };
        },
      ],
    ),
  ])("of %s puts the file, its values, the cells and the item back, and it can be done again", async (_, make) => {
    for (const isRunBetween of [false, true]) {
      const { w, ask, scans, raised } = await make();
      const [before, items] = [state(w, ...scans), itemsNow(w)];
      const open = () => itemsNow(w).filter(([, s]) => s === "open");
      const { written } = await doIt(w, ask);
      await undoOf(w, written.is === "done" ? written.change! : "", scans[0]!);
      expect(state(w, ...scans)).toEqual(before);
      expect(itemsNow(w).slice(0, items.length)).toEqual(items);
      // Undo takes no line off the tab, so the item the click raised is open beside the one it closed.
      expect(open()).toHaveLength(items.length + raised);
      if (isRunBetween) {
        // The reading step of the next run says one thing of a receipt, and closes the rest.
        await readStep(w, { store: true });
        expect(open()).toHaveLength(1);
      }
      expect((await doIt(w, ask)).written.is).toBe("done");
      expect(open()).toHaveLength(raised);
      expect(await runAfter(w)).toEqual(NOTHING_LEFT);
    }
  });
});

describe("a filing whose click couldn't move the scan", () => {
  /** The admin's filing that Drive didn't move the scan for; its Change. */
  async function clickNotMoved(w: HandWorld, scan: string): Promise<string> {
    const known = new Set((await logged(w)).changes.map((c) => c.id));
    w.drive.failMove = scan;
    expect((await doIt(w, onLine(w, scan))).written.is).toBe("part");
    w.drive.failMove = null;
    const isFiling = (t: { kind: string; where?: string }) => t.kind === "cell" && t.where === "Finance sheet";
    return (await logged(w)).changes.find((c) => !known.has(c.id) && c.targets.some(isFiling))!.id;
  }

  it.each([
    ["before the next run", false],
    ["after the next run moved it", true],
  ])("is undone %s, with the line named for it, and no run files it there", async (_, isMoved) => {
    const { w, scan } = await oneScan([BAKERY]);
    const now = () => [isInInbox(w, scan), decidedOn(w, scan), chips(w)];
    const before = now();
    const change = await clickNotMoved(w, scan);
    if (isMoved) await runAfter(w);
    expect(isInInbox(w, scan)).toBe(!isMoved);
    await undoOf(w, change, scan);
    expect(now()).toEqual(before);
    expect([(await runAfter(w)).counts, chips(w)]).toEqual([{ filed: 0 }, []]);
  });

  it("is undone too when the scan has its name from a filing undone before: the line named for it tells", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    const { written } = await doIt(w, onLine(w, scan));
    await undoOf(w, written.is === "done" ? written.change! : "", scan);
    const { name } = fileOf(w, scan);
    const change = await clickNotMoved(w, scan);
    expect(fileOf(w, scan).name).toBe(name);
    await undoOf(w, change, scan);
    expect([isInInbox(w, scan), chips(w)]).toEqual([true, []]);
  });
});

describe("what undo can't take back", () => {
  it("a filing that a second click finished, until Receipt is cleared, and the refusal names the line", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    w.drive.failMove = scan;
    await doIt(w, onLine(w, scan));
    w.drive.failMove = null;
    const { written } = await doIt(w, onLine(w, scan));
    const why = await whyKept(w, scan, "each");
    expect(why.map((r) => r!.kind)).toEqual(["changed by a later change", "file in use"]);
    const [date, vendor, amount] = BAKERY;
    expect(keptWords(why[1]!, w.program)).toBe(
      `This file is the receipt on ${vendor}, ${date}, ${amount}, October: Call support`,
    );

    gridOf(w)[1]![RECEIPT] = cell("");
    // Until then the file is in its month's folder, with no line.
    expect(await planNow(w, onLine(w, scan))).toEqual({ ok: false, why: BY_HAND_SAYS.filed });
    await undoOf(w, written.is === "done" ? written.change! : "", scan);
    expect([isInInbox(w, scan), itemsNow(w)]).toEqual([true, [[UNSURE, "open", scan]]]);
    expect((await doIt(w, onLine(w, scan))).written.is).toBe("done");
    expect([chips(w).length, isInInbox(w, scan)]).toEqual([1, false]);
  });

  // Not as it should be: #736 mended this for a receipt that is set aside, and not for a filing.
  it("a filing that stopped at its last write, its item's closing: before a second click, after it, or once that is undone", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    const tool = w.ports.sheet(w.tool.id);
    const { batchUpdate } = tool;
    tool.batchUpdate = () => Promise.reject(new Error("Sheets is down"));
    expect((await doIt(w, onLine(w, scan))).written.is).toBe("part");
    tool.batchUpdate = batchUpdate;
    expect([chips(w).length, isInInbox(w, scan), itemsNow(w)]).toEqual([1, false, [[UNSURE, "open", scan]]]);
    expect(await whyKept(w, scan, "each")).toEqual([{ kind: "changed by hand", target: "cell" }]);

    const { written } = await doIt(w, onLine(w, scan));
    const byTheSecond = [expect.objectContaining({ kind: "changed by a later change" })];
    expect(await whyKept(w, scan, "each")).toEqual(byTheSecond);
    await undoOf(w, written.is === "done" ? written.change! : "", scan);
    expect([itemsNow(w), await whyKept(w, scan, "each")]).toEqual([[[UNSURE, "open", scan]], byTheSecond]);
  });
});

describe("a line named or undone before", () => {
  it("a filing with a note after Details that held a bank identifier is undone, though the log has none of it", async () => {
    const { w, scan } = await oneScan([TIPPED]);
    const held = "From DE00123456781234567890";
    gridOf(w)[1]![DETAILS] = cell(held);
    const { written } = await doIt(w, onLine(w, scan, 2, { reason: { kind: "tip" } }));
    expect(gridOf(w)[1]![DETAILS]!.text).toMatch(new RegExp(`^${held}; \\S`));
    await undoOf(w, written.is === "done" ? written.change! : "", scan);
    expect([gridOf(w)[1]![DETAILS]!.text, chips(w), isInInbox(w, scan)]).toEqual([held, [], true]);
  });

  it("after an undo the admin files it by hand on the same line, or on another, and a run leaves it there", async () => {
    for (const row of [2, 3]) {
      const { w, scan } = await oneScan([BAKERY, ["08.10.2026", "Example Bakery", "€13.40"]]);
      const { written } = await doIt(w, onLine(w, scan));
      await undoOf(w, written.is === "done" ? written.change! : "", scan);
      // A run doesn't repeat it.
      const { counts } = await runAfter(w);
      expect([counts, chips(w)]).toEqual([{ filed: 0 }, []]);
      expect((await doIt(w, onLine(w, scan, row))).written.is).toBe("done");
      expect(chips(w)).toEqual([[`${OCTOBER} ${row === 2 ? "06" : "08"}.10.2026 Example Bakery €13.40`, scan]]);
      expect(await runAfter(w)).toEqual(NOTHING_LEFT);
    }
  });

  it("after an undo a receipt of two pages can be filed, though another one's pages have taken the same names", async () => {
    const w = await handWorld([BAKERY, ["08.10.2026", "Example Bakery", "€13.40"]]);
    const [a, b] = ["A", "B"].map((of) => {
      const first = addScan(w, `${of} 1`, {}, { pages: 2 });
      return [first, addScan(w, `${of} 2`, {}, { partOf: { fileId: first, place: 2 } })] as const;
    }) as [readonly [string, string], readonly [string, string]];
    await settle(w);
    const { written } = await doIt(w, onLine(w, a[0]));
    await undoOf(w, written.is === "done" ? written.change! : "", a[0]);
    expect((await doIt(w, onLine(w, b[0]))).written.is).toBe("done");
    expect(a.map((id) => fileOf(w, id).name)).toEqual(b.map((id) => fileOf(w, id).name));

    expect(await planNow(w, onLine(w, a[0], 3))).toMatchObject({ ok: true, state: "to do", needs: null });
    expect(await planNow(w, onLine(w, a[1], 3))).toEqual({ ok: false, why: BY_HAND_SAYS.aPage });
    expect(await planNow(w, onLine(w, b[0]))).toMatchObject({ ok: true, state: "done" });
    expect((await doIt(w, onLine(w, a[0], 3))).written.is).toBe("done");
    expect(a.map((id) => isInInbox(w, id))).toEqual([false, false]);
    expect(chips(w).map(([line]) => line)).toEqual([
      `${OCTOBER} ${BAKERY.join(" ")}`,
      `${OCTOBER} 08.10.2026 Example Bakery €13.40`,
    ]);
    // Its file ID, by which a page is linked, is no file's name in Drive.
    for (const { name } of w.drive.files) for (const id of [...a, ...b]) expect(name).not.toContain(id);
    expect(await runAfter(w)).toEqual(NOTHING_LEFT);
  });

  it("wins over a line named for the scan earlier, whichever way the admin decides now", async () => {
    const lines: Line[] = [BAKERY, BOOKS];
    const named = { target: { tab: OCTOBER, row: 3 } };
    const filing = await oneScan(lines, UNSURE, {}, named);
    await doIt(filing.w, onLine(filing.w, filing.scan));
    const saying = await oneScan(lines, UNSURE, {}, named);
    await doIt(saying.w, { do: "not this line", scan: saying.scan, lines: [lineAt(saying.w, OCTOBER, 3)] });
    for (const { w, scan } of [filing, saying]) expect(decidedOn(w, scan).target).toBeUndefined();
    expect(await runAfter(filing.w)).toEqual(NOTHING_LEFT);
    // The bakery's line still fits it, so a run asks about that one, and files nothing.
    const { counts, raise } = await runAfter(saying.w);
    expect([counts, raise.length]).toEqual([{ filed: 0 }, 1]);
    expect(chips(filing.w)).toEqual([[`${OCTOBER} ${BAKERY.join(" ")}`, filing.scan]]);
    expect(chips(saying.w)).toEqual([]);
  });
});

describe("a write that stops half way", () => {
  const LEFTOVER = "Its pages are one PDF in the month's folder. It stays there, and nothing points at it.";

  /** What is left once the action is whole, whatever happened on the way: a second raised item shows. */
  const end = (w: HandWorld, scans: readonly string[]) => ({
    chips: chips(w).map(([line]) => line),
    details: gridOf(w).map((r) => r[DETAILS]?.text),
    folders: scans.map((id) => folderOf(w, id)),
    decided: scans.map((id) => decidedOn(w, id)),
    open: openNow(w).map((o) => o.kind),
    readBy: scans.map((id) => readingOn(w, id)?.by),
  });

  /** `isLate`: Drive's search catches up only after the first click. */
  const ACTIONS: [string, () => Promise<{ w: HandWorld; ask: Ask; scans: string[]; isLate?: true }>][] = [
    [
      "a filing in a month with two folders",
      async () => {
        const { w, scan } = await oneScan([BAKERY]);
        await twoFolders(w, OCTOBERS_FOLDER);
        caughtUp(w);
        return { w, ask: onLine(w, scan), scans: [scan] };
      },
    ],
    [
      "a filing of two pages in a month with two folders, whose older one shows late",
      async () => {
        const { w, first, page } = await twoPages([BAKERY]);
        await twoFolders(w, OCTOBERS_FOLDER);
        return { w, ask: onLine(w, first), scans: [first, page], isLate: true };
      },
    ],
    [
      "a filing with a tip",
      async () => {
        const { w, scan } = await oneScan([TIPPED, TIPPED]);
        return { w, ask: onLine(w, scan, 2, { reason: { kind: "tip" } }), scans: [scan] };
      },
    ],
    [
      "a filing with a tip of a receipt with no reading stored",
      async () => {
        const { w, scan } = await onePicture([TIPPED]);
        return { w, ask: onLine(w, scan, 2, { reason: { kind: "tip" } }), scans: [scan] };
      },
    ],
    [
      "a filing of two pages",
      async () => {
        const { w, first, page } = await twoPages([BAKERY, BAKERY]);
        return { w, ask: onLine(w, first), scans: [first, page] };
      },
    ],
    [
      "Not This Line",
      async () => {
        const { w, scan } = await oneScan([BAKERY]);
        return { w, ask: { do: "not this line", scan, lines: [lineAt(w, OCTOBER, 2)] }, scans: [scan] };
      },
    ],
    [
      "Not a Receipt",
      async () => {
        const { w, scan } = await oneScan([BAKERY]);
        return { w, ask: aside(scan, "not-a-receipt"), scans: [scan] };
      },
    ],
    [
      "The Program Didn't Pay, with the card in its text",
      async () => {
        const { w, scan } = await onePicture([BAKERY], `${TILL}\nKarte ****1111`);
        w.program = { ...w.program, personalCards: ["1111"] };
        return { w, ask: aside(scan, "not-ours"), scans: [scan] };
      },
    ],
    [
      "A Copy of a receipt on a line, with the same file name",
      async () => {
        const { w, scan, filed, line } = await oneFiled("Scan 0001");
        return { w, ask: aside(scan, "copy", line), scans: [scan, filed] };
      },
    ],
    [
      "A Copy of a receipt in a finished year's folder",
      async () => {
        const { w, scan } = await oneScan([BAKERY, BOOKS]);
        const kept = linked(w, 3, ELSEWHERE.at(-1)![1]);
        return { w, ask: aside(scan, "copy", lineAt(w, OCTOBER, 3)), scans: [scan, kept] };
      },
    ],
    [
      "Not a Receipt of two pages",
      async () => {
        const { w, first, page } = await twoPages([BAKERY]);
        return { w, ask: aside(first, "not-a-receipt"), scans: [first, page] };
      },
    ],
  ];

  it.each(ACTIONS)(
    "%s, with any one call to Google failing: it says what is in and what isn't, and asking again ends the same",
    { timeout: 60_000 },
    async (_, make) => {
      const whole = await make();
      const { ports: counted, count } = breaking(whole.w, 0, "before it lands");
      const plan = await planNow(whole.w, whole.ask);
      await click(whole.w, whole.ask, plan.ok ? plan.mark : "", { ports: counted });
      const wanted = end(whole.w, whole.scans);
      let parts = 0;
      for (const when of ["before it lands", "after it lands"] as const) {
        for (let n = 1; n <= count.calls; n++) {
          const at = `call ${n} of ${count.calls}, ${when}`;
          const { w, ask, scans, isLate } = await make();
          const before = everything(w);
          const first = await planNow(w, ask);
          const { ports } = breaking(w, n, when);
          const clicked = await click(w, ask, first.ok ? first.mark : "", { ports }).catch((err: unknown) => err);
          // It throws only with nothing changed.
          if (clicked instanceof Error) expect(everything(w), at).toBe(before);
          else {
            const { written } = clicked as { written: Awaited<ReturnType<typeof doIt>>["written"] };
            if (written.is === "part") {
              parts++;
              expect(written.left.at(-1), at).toBe("Do it again to finish.");
              expect(written.left.length, at).toBeGreaterThan(1);
              expect([...written.done, ...written.left].join(" "), at).not.toMatch(/\d|\brow\b/);
            } else expect(written.is, at).toBe("done");
          }
          expect(chips(w).length, at).toBeLessThanOrEqual(1);
          if (isLate) caughtUp(w);
          // The page reads again, and the admin clicks again: also when the first click was whole.
          const again = await planNow(w, ask);
          expect(again, at).toMatchObject({ ok: true });
          const second = await click(w, ask, again.ok ? again.mark : "");
          expect(second.written, at).toMatchObject({ is: "done" });
          expect(end(w, scans), at).toEqual(wanted);
          expect(await runAfter(w), at).toEqual(NOTHING_LEFT);
        }
      }
      expect(parts).toBeGreaterThan(1);
    },
  );

  it("after the pages went up as one PDF and before the line: that file stays, and the next click makes its own", async () => {
    const { w, first } = await twoPages([BAKERY]);
    const ask = onLine(w, first);
    const write = w.sheets.writeCells.bind(w.sheets);
    // A clear no: with no answer, the line may have it.
    w.sheets.writeCells = () => Promise.reject(Object.assign(new Error("Not allowed"), { status: 403 }));
    const { written } = await doIt(w, ask);
    expect(written).toMatchObject({ is: "part", done: [LEFTOVER] });
    w.sheets.writeCells = write;
    expect((await doIt(w, ask)).written.is).toBe("done");
    expect([w.drive.files.filter((f) => f.appProperties.mergedFrom === first).length, chips(w).length]).toEqual([2, 1]);
  });

  /** The line is written, and then Drive is down: the scan stays in the inbox. */
  async function notMoved() {
    const { w, scan } = await oneScan([BAKERY]);
    w.drive.failMove = scan;
    const ask = onLine(w, scan);
    const { plan, written } = await doIt(w, ask);
    w.drive.failMove = null;
    return { w, scan, ask, plan, written };
  }

  it("after the line and before the scan moves: the admin reads both, and the same click again finishes it", async () => {
    const { w, scan, ask, plan, written } = await notMoved();
    expect(written).toMatchObject({
      is: "part",
      done: ["The receipt is on the bank line."],
      left: [
        "It isn't known whether its file is out of the receipts inbox.",
        "Its item on the Needs attention tab is still open.",
        "Do it again to finish.",
      ],
    });
    // On a page read since, it is begun, on the same line.
    expect(await planNow(w, ask)).toMatchObject({ state: "begun", filesTo: plan.filesTo, needs: null });
    expect(itemsNow(w)).toEqual([[UNSURE, "open", scan]]);
    // The mark is of before: it asks for the same thing, so it needs no new page.
    expect((await click(w, ask, plan.mark)).written).toMatchObject({ is: "done" });
    expect([chips(w).length, isInInbox(w, scan), itemsNow(w)]).toEqual([1, false, [[UNSURE, "closed", scan]]]);
  });

  it("because the month's folder has the same content, after the reading was saved: no click is asked for that can't help", async () => {
    const { w, scan } = await onePicture([BAKERY]);
    const month = w.drive.addPath(["2026 Demo Finances", "Demo test", "(10) October 2026 Receipts"]);
    w.drive.putFile(month, "By hand.pdf", Buffer.from("Picture"));
    expect((await doIt(w, onLine(w, scan))).written).toMatchObject({
      is: "part",
      left: [
        "The receipt isn't on the bank line.",
        BY_HAND_SAYS.sameContent,
        "Its item on the Needs attention tab is still open.",
      ],
    });
    expect((await doIt(w, onLine(w, scan))).written).toMatchObject({ is: "refused", why: BY_HAND_SAYS.sameContent });
  });

  it.each([
    [OCTOBER, 3, "Do it again to finish."],
    [NOVEMBER, 2, "Something about this receipt changed meanwhile. Read the page again."],
  ])(
    "because the other Mac filed it on a line of %s just before the write: it is on both, and the admin is told that it may not be whole",
    async (tab, row, last) => {
      const { w, scan } = await oneScan([BAKERY, BAKERY]);
      gridOf(w, NOVEMBER).push(bankLine(["02.11.2026", "Example Bakery", "€13.40"]));
      const mine = onLine(w, scan, 2);
      const theirs: Ask = { do: "file", scan, line: lineAt(w, tab, row) };
      const [plan, their] = [await planNow(w, mine), await planNow(w, theirs)];
      const write = w.sheets.writeCells.bind(w.sheets);
      w.sheets.writeCells = async (...args) => {
        w.sheets.writeCells = write;
        expect((await click(w, theirs, their.ok ? their.mark : "")).written!.is).toBe("done");
        return write(...args);
      };
      const { written } = await click(w, mine, plan.ok ? plan.mark : "");
      expect(chips(w)).toHaveLength(2);
      expect(written).toMatchObject({
        is: "part",
        done: ["The receipt is on the bank line."],
        left: [
          "It isn't known whether its file is out of the receipts inbox.",
          "Its item on the Needs attention tab is still open.",
          last,
        ],
      });
      expect(await planNow(w, mine)).toMatchObject({
        ok: false,
        why: expect.stringContaining("on a bank line already") as string,
      });
      const IN_USE = expect.objectContaining({ kind: "file in use" }) as unknown;
      expect(await whyKept(w, scan, "each")).toEqual(tab === OCTOBER ? [IN_USE, IN_USE] : [null, IN_USE]);
    },
  );

  it.each([
    [OCTOBER, 3],
    [NOVEMBER, 2],
  ])(
    "the other Mac files it on a line of %s, at any call of this click: on both only after the last look",
    async (tab, row) => {
      /** This click with the other Mac's, whole, just before its `n`th call; none for 0. */
      const both = async (n: number) => {
        const { w, scan } = await onePicture([BAKERY, BAKERY]);
        gridOf(w, NOVEMBER).push(bankLine(["02.11.2026", "Example Bakery", "€13.40"]));
        const mine = onLine(w, scan, 2);
        const theirs: Ask = { do: "file", scan, line: lineAt(w, tab, row) };
        const [plan, their] = [await planNow(w, mine), await planNow(w, theirs)];
        const { ports, count } = breaking(w, n, async () => {
          await click(w, theirs, their.ok ? their.mark : "");
        });
        await click(w, mine, plan.ok ? plan.mark : "", { ports });
        return { lines: chips(w).length, order: count.order };
      };
      const { order } = await both(0);
      const onBoth: string[] = [];
      for (const [i, name] of order.entries()) {
        const { lines } = await both(i + 1);
        if (lines > 1) onBoth.push(name);
        else expect(lines, name).toBe(1);
      }
      // The write path's own last read of the tab, the log's row, and the write.
      expect(onBoth).toEqual(["sheet.readCells", "log.batchUpdate", "sheet.writeCells"]);
    },
  );

  it("the other Mac files the month's other first receipt, at any call of this click: the month gets one folder", async () => {
    const MONTH = "(10) October 2026 Receipts";
    const both = async (n: number) => {
      const w = await handWorld([BAKERY, BOOKS]);
      const [mine, theirs] = [addScan(w, "Mine"), addScan(w, "Theirs", { vendor: "Example Books", amount: "€30.00" })];
      for (const scan of [mine, theirs]) openItem(w, UNSURE, scan);
      await settle(w);
      const [ask, their] = [onLine(w, mine, 2), onLine(w, theirs, 3)];
      const [plan, other] = [await planNow(w, ask), await planNow(w, their)];
      const { ports, count } = breaking(w, n, async () => {
        await click(w, their, other.ok ? other.mark : "");
      });
      const { written } = await click(w, ask, plan.ok ? plan.mark : "", { ports });
      // Whoever was refused clicks again.
      for (const asked of [ask, their]) expect((await doIt(w, asked)).written.is).toBe("done");
      return { folders: w.drive.folders.filter((f) => f.name === MONTH).length, order: count.order, written };
    };
    const { order } = await both(0);
    for (const [i, name] of order.entries()) {
      const { folders, written } = await both(i + 1);
      expect([folders, ["done", "refused"].includes(written!.is)], name).toEqual([1, true]);
    }
  });

  it("is refused in plain words, with nothing written, while the lock it makes the month's folder under is held", async () => {
    const { w, scan } = await oneScan([BAKERY]);
    const before = everything(w);
    w.isLocked = true;
    expect((await doIt(w, onLine(w, scan))).written).toEqual({ is: "locked", why: "A run is going" });
    expect(everything(w)).toBe(before);
    // With the folder there, it needs no lock.
    for (const [, path] of folderPaths(w)) w.drive.addPath(path);
    expect((await doIt(w, onLine(w, scan))).written.is).toBe("done");
  });

  it.each<[string, () => Promise<{ w: HandWorld; scan: string }>]>([
    ["that has its reading", () => oneScan([BAKERY])],
    ["with no reading stored", () => onePicture([BAKERY])],
    ["whose filing stopped before its file moved", notMoved],
  ])(
    "the other Mac files a receipt %s on the same line, at any call of this click: it never throws, nor says that the line hasn't it",
    async (_, make) => {
      const both = async (n: number) => {
        const { w, scan } = await make();
        const ask = onLine(w, scan);
        const plan = await planNow(w, ask);
        const mark = plan.ok ? plan.mark : "";
        const { ports, count } = breaking(w, n, async () => void (await click(w, ask, mark)));
        const { written } = await click(w, ask, mark, { ports });
        return { written, calls: count.calls, lines: chips(w).length };
      };
      const { calls } = await both(0);
      const said = new Set<string | undefined>();
      for (let n = 1; n <= calls; n++) {
        const { written, lines } = await both(n);
        expect(lines, `at call ${n}`).toBe(1);
        said.add(written?.is);
        if (written?.is === "refused") expect(written.plan, `at call ${n}`).toMatchObject({ state: "done" });
        if (written?.is !== "part") continue;
        expect(written.left, `at call ${n}`).not.toContain("The receipt isn't on the bank line.");
        expect(written.left, `at call ${n}`).not.toContain(BY_HAND_SAYS.sameContent);
      }
      expect(said).toContain("refused");
    },
  );

  it("after the line and before the scan moves: the next run finishes it too", async () => {
    const { w, scan, ask } = await notMoved();
    const { counts, over, raise, problems } = await runAfter(w);
    expect([counts, raise, problems]).toEqual([{ filed: 0, finished: 1 }, [], []]);
    expect(over).toEqual([{ kind: UNSURE, fileId: scan, how: "Filed in a run" }]);
    expect([chips(w).length, isInInbox(w, scan)]).toEqual([1, false]);
    // Its item is the run's to close; a click before that closes it.
    expect((await doIt(w, ask)).written.is).toBe("done");
    expect(itemsNow(w)).toEqual([[UNSURE, "closed", scan]]);
  });

  it("between its pages, in a month whose older folder shows late: the next run finishes it too", async () => {
    const { w, first, page } = await twoPages([BAKERY]);
    const [older, newer] = await twoFolders(w, OCTOBERS_FOLDER);
    w.drive.failMove = page;
    expect((await doIt(w, onLine(w, first))).written.is).toBe("part");
    w.drive.failMove = null;
    caughtUp(w);
    const { counts, problems } = await runAfter(w);
    expect([counts, problems]).toEqual([{ filed: 0, finished: 1 }, []]);
    const [[, combined]] = chips(w) as [[string, string]];
    expect([combined, first, page].map((id) => fileOf(w, id).folderId)).toEqual([newer, newer, older]);
    expect(w.drive.files.filter((f) => f.appProperties.mergedFrom === first)).toHaveLength(1);
  });
});

describe("what reaches it", () => {
  const [LOOK, BY_HAND] = ["src/tools/receipts-inbox/by-hand-look.ts", "src/tools/receipts-inbox/by-hand.ts"];
  /** The app's click, whose own test says that its route alone reaches it (app-single-action.test.ts). */
  const CLICK = "src/app/server/file-receipt.ts";
  /** The app's pages, which only read, and make a plan's look of what they have read. */
  const PAGES = "src/tools/receipts-inbox/receipt-look.ts";
  /** A form's filing, which writes by the same Change and files no receipt (receipts-inbox-records.test.ts). */
  const RECORDS = "src/tools/receipts-inbox/records.ts";
  /** The Cash tab's writer, the same way. What reaches it is receipts-inbox-cash.test.ts's. */
  const CASH = "src/tools/receipts-inbox/cash.ts";

  it("is only the app's click, and the pages' look, so no other route, run, tool or entry point can file by it", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    for (const f of [LOOK, BY_HAND, CLICK, PAGES, RECORDS, CASH]) expect(files).toContain(f);
    const edges = [...fileEdges("src").edges, ...fileEdges("scripts").edges];
    const importers = (of: string) => edges.filter((e) => e.to === of).map((e) => e.from);
    expect([importers(BY_HAND), importers(LOOK)]).toEqual([
      [CLICK, CASH, RECORDS],
      [BY_HAND, CASH, PAGES, RECORDS],
    ]);
    const naming = (names: RegExp) => files.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(naming(/receipts-inbox\/by-hand|["'`]\.\/by-hand/)).toEqual([CLICK, BY_HAND, CASH, PAGES, RECORDS]);
    expect(naming(/\b(?:check|write)ByHand\b/)).toEqual([CLICK, BY_HAND]);
  });

  it("and the click only files: nothing in the app asks for Not This Line", () => {
    const asking = sourceFiles("src").filter((f) =>
      /do: "not this line"/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(asking).toEqual([BY_HAND]);
  });
});
