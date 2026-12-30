// Filing receipts as a step of a run: another scan of an undone receipt, a filing taken off by hand, and Google failing
// part-way. Synthetic data only.

import { describe, expect, it } from "vitest";
import { resolveDriveTarget } from "../src/shared/config";
import { formatDate } from "../src/shared/dates";
import type { RowSubject } from "../src/shared/items/key";
import { keptWords } from "../src/shared/undo/words";
import { withLog } from "../src/shared/write-path/run";
import { cell } from "../src/sandbox/fakes/sheets";
import type { ReceiptItem } from "../src/tools/receipts-inbox/items";
import type { RawReading } from "../src/tools/receipts-inbox/manifest";
import { runFile } from "../src/tools/receipts-inbox/run";
import type { ScanDecisions } from "../src/tools/receipts-inbox/scans";
import {
  addScan,
  bankLine,
  chips,
  confirmLines,
  DriveScans,
  inboxOf,
  isInInbox,
  leftBy,
  type Line,
  linesSaid,
  logOf,
  NOVEMBER,
  OCTOBER,
  RECEIPT,
  runConfirmed,
  runStep,
  type StepWorld,
  stepWorld,
  undoFiling,
  undoOf,
  whyKept,
} from "./helpers/file-step-world";
import { DEMO_PROGRAM, demoContext } from "./helpers/log-rows";

const BAKERY: Line = ["06.10.2026", "Example Bakery", "€13.40"];
const BOOKS: Line = ["20.10.2026", "Example Books", "€30.00"];
const ON_BAKERY = `${OCTOBER} 06.10.2026 1340 #1`;
const gridOf = (w: StepWorld, tab = OCTOBER) => w.sheets.tab(tab).grid;
const lineWords = (s: RowSubject): string => `${s.tab} ${formatDate(s.date)} ${s.cents} #${s.place}`;
const itemOf = (raise: readonly ReceiptItem[], fileId: string) => {
  const item = raise.find((i) => i.fileId === fileId);
  return item && [item.reason, ...item.lines.map(lineWords)];
};
const chipTo = (id: string) => cell("", { chipUris: [`https://drive.google.com/file/d/${id}/view`] });

async function undone(more: Line[] = []) {
  const w = await stepWorld([BAKERY]);
  const scan = addScan(w, "Scan A");
  await runConfirmed(w);
  await undoFiling(w, scan);
  for (const line of more) gridOf(w).push(bankLine(line));
  return { w, scan };
}

/** The admin files one scan on the line they name, through the log. */
async function fileByHand(w: StepWorld, fileId: string, tab: string, row: number): Promise<void> {
  const { manifest } = await new DriveScans(w).load();
  manifest.entries.find((e) => e.fileId === fileId)!.target = { tab, row };
  const run = `20261114-1610${String(w.runs++).padStart(2, "0")}-a1b2c3`;
  const ports = withLog(w.ports, demoContext(w.tool, { run, via: "app" }));
  const result = await runFile(
    {
      sheets: await ports.openSheets(w.finance),
      drive: await ports.openDrive(),
      mergePdfs: w.ports.mergePdfs,
      log: () => {},
      keys: ports,
    },
    {
      dryRun: false,
      manifest,
      aliases: w.aliases,
      program: w.program,
      years: [w.year],
      mergedDir: "/sandbox/local/merged",
      targets: { sheet: w.finance, drive: resolveDriveTarget(w.program, {}), production: false },
      only: new Set([fileId]),
    },
  );
  expect(result.filed.map((f) => f.fileId)).toEqual([fileId]);
}

describe("a second scan of a receipt an undo took off a line", () => {
  it.each<[string, Partial<RawReading>, string]>([
    ["has the same content and another vendor's name", { vendor: "EB Backwaren" }, "Scan A"],
    ["is read a day later", { date: "06.10.2026" }, "Scan B"],
    ["is read a day earlier", { date: "04.10.2026" }, "Scan B"],
    ["is read as an invoice", { date: "01.10.2026", kind: "invoice" }, "Scan B"],
  ])("is held too when it %s", async (_, read, content) => {
    const { w } = await undone();
    const second = addScan(w, "Scan B", read, {}, content);
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(itemOf(result.raise, second)).toEqual(["undone", ON_BAKERY]);
  });

  it.each<[string, (w: StepWorld, first: string) => string]>([
    [
      "the first is marked a copy of it",
      (w, first) => {
        const second = addScan(w, "Scan B", { vendor: "EB Backwaren" });
        w.stored.get(first)!.decisions = { duplicateOf: second };
        return second;
      },
    ],
    [
      "the first is marked a copy of it, and can't be read any more",
      (w, first) => {
        const second = addScan(w, "Scan B");
        w.stored.set(first, { read: { unreadable: "Too dark" }, decisions: { duplicateOf: second } });
        return second;
      },
    ],
  ])("is held too when %s", async (_, add) => {
    const { w, scan } = await undone();
    const second = add(w, scan);
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(itemOf(result.raise, second)).toEqual(["undone", ON_BAKERY]);
  });

  it("is held too when it was marked a copy of the first, and the first of a third", async () => {
    const { w, scan } = await undone();
    const third = addScan(w, "Scan C", { vendor: "EB Backwaren" });
    addScan(w, "Scan B", { vendor: "Bakery EB" }, { duplicateOf: scan });
    w.stored.get(scan)!.decisions = { duplicateOf: third };
    await runConfirmed(w);
    expect(chips(w)).toEqual([]);
  });

  it("is held too when the first is a page of another receipt by now", async () => {
    const { w, scan } = await undone();
    const cover = addScan(w, "Cover", { vendor: "Example Books", amount: "€77.00" }, { pages: 2 });
    w.stored.get(scan)!.decisions = { partOf: { fileId: cover, place: 2 } };
    const second = addScan(w, "Scan B");
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(itemOf(result.raise, second)).toEqual(["undone", ON_BAKERY]);
  });

  it("isn't put there by a line a person had named for it before the undo", async () => {
    const w = await stepWorld([BAKERY]);
    const scan = addScan(w, "Scan A");
    await runConfirmed(w);
    addScan(w, "Scan B", {}, { target: { tab: OCTOBER, row: 2 } });
    await undoFiling(w, scan);
    await runConfirmed(w);
    expect(chips(w)).toEqual([]);
  });

  it("is another receipt when its date is further off than a bank line may be", async () => {
    const { w } = await undone([["12.10.2026", "Example Bakery", "€13.40"]]);
    const other = addScan(w, "Scan B", { date: "11.10.2026" });
    await runConfirmed(w);
    expect(chips(w).map(([, id]) => id)).toEqual([other]);
  });
});

describe("the lines an undone receipt is offered", () => {
  it("leave out the one this run gave another receipt", async () => {
    const { w, scan } = await undone([["08.10.2026", "Example Bakery", "€13.40"]]);
    const other = addScan(w, "Scan B", { vendor: "Example Garage" }, { target: { tab: OCTOBER, row: 2 } });
    const { result } = await runConfirmed(w);
    expect(chips(w).map(([, id]) => id)).toEqual([other]);
    expect(itemOf(result.raise, scan)).toEqual(["undone", `${OCTOBER} 08.10.2026 1340 #1`]);
  });

  it("are none, and it waits, when the only one went to another receipt", async () => {
    const { w, scan } = await undone();
    addScan(w, "Scan B", { vendor: "Example Garage" });
    const { result } = await runConfirmed(w);
    expect(chips(w)).toHaveLength(1);
    expect(itemOf(result.raise, scan)).toEqual(["waiting"]);
  });
});

describe("a filing an undo took back", () => {
  it("still counts after the receipt was filed by hand on another line of the month and taken off outside the app", async () => {
    const { w, scan } = await undone([BOOKS]);
    await fileByHand(w, scan, OCTOBER, 3);
    gridOf(w)[2]![RECEIPT] = cell("");
    Object.assign(
      w.drive.files.find((f) => f.id === scan)!,
      { folderId: inboxOf(w), parents: [inboxOf(w)] },
    );
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(itemOf(result.raise, scan)).toEqual(["undone", ON_BAKERY]);
  });

  it("is counted by receipt, not by filing, when its lines can't be found", async () => {
    const { w, scan } = await undone();
    gridOf(w, NOVEMBER).push(bankLine(["20.11.2026", "Example Books", "€30.00"]));
    await fileByHand(w, scan, NOVEMBER, 2);
    await undoFiling(w, scan);
    addScan(w, "Scan B");
    for (const tab of [OCTOBER, NOVEMBER]) gridOf(w, tab).splice(1, 1);
    const stepped = await runConfirmed(w);
    expect(stepped.outcome.counts).toEqual({ filed: 0, undoneNotFound: 1 });
    expect(linesSaid(stepped)[1]).toBe("1 receipt not filed again after an undo: The bank line can't be found");
  });
});

describe("a free reading of a vendor whose name is one word", () => {
  const note = "Read from its own text";

  it("isn't filed on a longer name that starts with it", async () => {
    const w = await stepWorld([["06.10.2026", "Example Garage", "€13.40"]]);
    const scan = addScan(w, "Scan A", { vendor: "Example", note });
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(itemOf(result.raise, scan)).toEqual(["vendor-disagrees", ON_BAKERY]);
  });

  it("is filed on that very name, however it is written, and on one its rule gives", async () => {
    const w = await stepWorld([
      ["06.10.2026", "KAUFMUSTER", "€13.40"],
      ["07.10.2026", "DISCOUNTO MUSTERSTADT EG", "€9.00"],
    ]);
    w.aliases = { ...w.aliases, vendors: [{ match: "Discounto", vendor: "Discounto" }] };
    addScan(w, "Scan A", { vendor: "Kaufmuster", note });
    addScan(w, "Scan B", { vendor: "Discounto", amount: "€9.00", note });
    expect((await runConfirmed(w)).outcome.counts).toEqual({ filed: 2 });
  });
});

describe("Google failing part-way", () => {
  async function twenty() {
    const line = (i: number): Line => [i < 10 ? "06.10.2026" : "06.11.2026", `Example Shop ${i}`, `€${20 + i}.00`];
    const all = Array.from({ length: 20 }, (_, i) => line(i));
    const w = await stepWorld(all.slice(0, 10));
    for (const l of all.slice(10)) gridOf(w, NOVEMBER).push(bankLine(l));
    const ids = all.map(([, vendor, amount], i) =>
      addScan(w, `Scan ${i}`, { vendor, amount, date: i < 10 ? "05.10.2026" : "05.11.2026" }),
    );
    return { w, ids, inInbox: () => ids.filter((id) => isInInbox(w, id)) };
  }

  it("keeps the month that was written, counts what wasn't, and the next run files the rest", async () => {
    const { w, ids, inInbox } = await twenty();
    w.sheets.throwOnTab = NOVEMBER;
    const first = await runConfirmed(w);
    expect(first.outcome.counts).toEqual({ filed: 10, notFiled: 10 });
    expect(linesSaid(first)).toEqual(["10 receipts filed", "10 receipts not filed: The next run tries again"]);
    expect(chips(w)).toHaveLength(10);
    expect(inInbox()).toEqual(ids.slice(10));
    expect(first.result.problems).toHaveLength(10);

    w.sheets.throwOnTab = null;
    const next = await runConfirmed(w);
    expect(linesSaid(next)).toEqual(["10 receipts filed"]);
    expect([chips(w).length, inInbox(), next.result.raise, next.result.problems]).toEqual([20, [], [], []]);
  });

  it("says once that a scan couldn't be moved, and the next run moves it", async () => {
    const { w, ids, inInbox } = await twenty();
    const stuck = ids[7]!;
    w.drive.failMove = stuck;
    const first = await runConfirmed(w, { open: [{ kind: 2, fileId: stuck }] });
    expect(linesSaid(first)).toEqual([
      "19 receipts filed",
      "1 receipt on a bank line, but still in the inbox: The next run moves it out",
    ]);
    expect(first.result.problems).toEqual([expect.stringMatching(/^Scan 7\.pdf: .*moving the file failed/)]);
    expect([chips(w).length, first.result.settle]).toEqual([20, []]);

    w.drive.failMove = null;
    const open = [{ kind: 2, fileId: stuck }];
    const preview = await runConfirmed(w, { dryRun: true, open });
    const next = await runConfirmed(w, { open });
    expect(linesSaid(preview)).toEqual([
      "Would file 0 receipts",
      "Would move 1 receipt on a bank line out of the inbox",
    ]);
    expect(linesSaid(next)).toEqual(["0 receipts filed", "1 receipt on a bank line moved out of the inbox"]);
    expect(next.outcome.counts).toEqual({ filed: 0, finished: 1 });
    expect(preview.outcome.counts).toEqual(next.outcome.counts);
    expect(next.result).toEqual({
      raise: [],
      settle: [{ kind: 2, fileId: stuck, how: "Filed in a run" }],
      leftOut: [],
      problems: [],
    });
    expect(preview.result).toEqual(next.result);
    expect(inInbox()).toEqual([]);
  });

  it.each([
    ["none of its pages moved", [true, true]],
    ["only its first page moved", [false, true]],
    ["only its second page moved", [true, false]],
  ])("finishes a receipt of two pages when %s", async (_, stays) => {
    const w = await stepWorld([BAKERY]);
    const first = addScan(w, "Page 1", {}, { pages: 2 });
    const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
    const stuck = [first, page].filter((_id, i) => stays[i]);
    const move = w.drive.moveFile.bind(w.drive);
    w.drive.moveFile = async (id, opts) => {
      if (stuck.includes(id)) throw new Error("Drive is down");
      return move(id, opts);
    };
    await runConfirmed(w);
    const [[, combined]] = chips(w) as [[string, string]];
    expect([first, page].filter((id) => isInInbox(w, id))).toEqual(stuck);

    w.drive.moveFile = move;
    const next = await runConfirmed(w);
    expect(next.outcome.counts).toEqual({ filed: 0, finished: 1 });
    expect([next.result.raise, next.result.problems, next.result.leftOut]).toEqual([[], [], []]);
    expect(chips(w).map(([, id]) => id)).toEqual([combined]);
    for (const id of [first, page]) {
      expect(isInInbox(w, id)).toBe(false);
      expect(w.drive.files.find((f) => f.id === id)!.appProperties.mergedInto).toBe(combined);
    }
    const after = await new DriveScans(w).load();
    expect(after.notes).toEqual([]);
    expect(after.manifest.entries.find((e) => e.fileId === first)!.parts).toHaveLength(1);
  });

  describe("a filing whose move failed", () => {
    async function moveFailed() {
      const w = await stepWorld([BAKERY]);
      const scan = addScan(w, "Scan A");
      w.drive.failMove = scan;
      await runConfirmed(w);
      return { w, scan, state: () => ({ lines: chips(w).length, inInbox: isInInbox(w, scan) }) };
    }
    /** A receipt of two pages on its line, with those of its pages still in the inbox that `stays` says. */
    async function pagesLeft(stays: readonly boolean[]) {
      const w = await stepWorld([BAKERY]);
      const first = addScan(w, "Page 1", {}, { pages: 2 });
      const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
      const stuck = [first, page].filter((_id, i) => stays[i]);
      const move = w.drive.moveFile.bind(w.drive);
      w.drive.moveFile = async (id, opts) => {
        if (stuck.includes(id)) throw new Error("Drive is down");
        return move(id, opts);
      };
      await runConfirmed(w);
      w.drive.moveFile = move;
      const [[, combined]] = chips(w) as [[string, string]];
      const folderOf = (id: string) => {
        const { folderId } = w.drive.files.find((f) => f.id === id)!;
        return w.drive.folders.find((f) => f.id === folderId)!.name;
      };
      const state = () => ({
        lines: chips(w).length,
        inInbox: [first, page].map((id) => isInInbox(w, id)),
        combined: folderOf(combined),
      });
      return { w, first, page, state };
    }
    const TAKEN_BACK = { lines: 0, inInbox: [true, true], combined: DEMO_PROGRAM.duplicatesFolder };

    /** The next run puts it on no line, and asks a person. */
    async function isntFiledAgain(w: StepWorld, scan: string) {
      const { result, outcome } = await runConfirmed(w);
      expect(outcome.counts.filed).toBe(0);
      expect(chips(w)).toEqual([]);
      expect(itemOf(result.raise, scan)).toEqual(["undone", ON_BAKERY]);
    }

    it("is undone before the next run: the line is cleared, the scan is in the inbox, and no run files it there", async () => {
      const { w, scan, state } = await moveFailed();
      w.drive.failMove = null;
      expect(await whyKept(w, scan, "each")).toEqual([null]);
      await undoFiling(w, scan);
      expect(state()).toEqual({ lines: 0, inInbox: true });
      await isntFiledAgain(w, scan);
    });

    it("is undone with the move the next run made, whose own undo names it, and no run files it there", async () => {
      const { w, scan, state } = await moveFailed();
      w.drive.failMove = null;
      await runConfirmed(w);
      expect(state()).toEqual({ lines: 1, inInbox: false });
      for (const how of ["each", "together"] as const) {
        const [filing, move] = await whyKept(w, scan, how);
        expect(filing).toBeNull();
        expect(move).toMatchObject({ kind: "move of a filing" });
        expect(keptWords(move!, w.program)).toBe(
          "The receipt is still on its line, so undo its filing instead: Filed the receipt for Example Bakery, 06.10.2026, €13.40, October",
        );
      }
      await expect(undoFiling(w, scan)).rejects.toThrow("The filing isn't undone");
      expect(state()).toEqual({ lines: 1, inInbox: false });

      await undoFiling(w, scan, "first");
      expect(state()).toEqual({ lines: 0, inInbox: true });
      // The move is gone with it.
      expect(await whyKept(w, scan, "each")).toEqual([
        expect.objectContaining({ kind: "changed by a later change" }),
        { kind: "an undo" },
      ]);
      await isntFiledAgain(w, scan);
    });

    it("is undone when a second run failed to move the scan too, before and after a third did", async () => {
      for (const isMoved of [false, true]) {
        const { w, scan, state } = await moveFailed();
        await runConfirmed(w);
        w.drive.failMove = null;
        if (isMoved) await runConfirmed(w);
        const named = expect.objectContaining({ kind: "move of a filing" });
        expect(await whyKept(w, scan, "each")).toEqual([null, named, ...(isMoved ? [named] : [])]);
        await undoFiling(w, scan, "first");
        expect(state()).toEqual({ lines: 0, inInbox: true });
        await isntFiledAgain(w, scan);
      }
    });

    describe.each([
      ["none of its pages moved", [true, true]],
      ["only its first page moved", [false, true]],
      ["only its second page moved", [true, false]],
    ])("of two pages, when %s", (_, stays) => {
      it.each([
        ["before the next run", false],
        ["after the next run moved the rest", true],
      ])("is undone %s, and no run files it there", async (_when, isFinished) => {
        const { w, first, state } = await pagesLeft(stays);
        if (isFinished) await runConfirmed(w);
        expect(state()).toMatchObject({ lines: 1, inInbox: isFinished ? [false, false] : stays });
        await undoFiling(w, first, "first");
        expect(state()).toEqual(TAKEN_BACK);
        await isntFiledAgain(w, first);
      });
    });

    it("of two pages has its later move undone alone, the next run leaves them for a person, and it is undone then", async () => {
      const { w, first, page, state } = await pagesLeft([true, true]);
      await runConfirmed(w);

      await undoFiling(w, first);
      const { result, outcome } = await runConfirmed(w);
      expect([isInInbox(w, first), isInInbox(w, page), chips(w).length]).toEqual([true, true, 1]);
      expect([outcome.counts, result.leftOut]).toEqual([
        { filed: 0 },
        [{ fileId: first, reason: "row-outside-month" }],
      ]);
      await undoFiling(w, first, "first");
      expect(state()).toEqual(TAKEN_BACK);
      await isntFiledAgain(w, first);
    });

    describe("of two pages, when Google was still down for the second, so the log has no move of it", () => {
      async function stillDown() {
        const w = await stepWorld([BAKERY]);
        const first = addScan(w, "Page 1", {}, { pages: 2 });
        const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
        const { moveFile, getFile } = w.drive;
        /** Google fails the first page's move, and from then on every look at the second. */
        const goDown = () => {
          let isDown = false;
          w.drive.moveFile = async () => {
            isDown = true;
            throw new Error("Drive is down");
          };
          w.drive.getFile = async (id) => {
            if (isDown && id === page) throw new Error("Drive is down");
            return getFile.call(w.drive, id);
          };
        };
        const comeBack = () => void Object.assign(w.drive, { moveFile, getFile });
        goDown();
        await runConfirmed(w);
        comeBack();
        const inInbox = () => [first, page].map((id) => isInInbox(w, id));
        return { w, first, page, goDown, comeBack, inInbox };
      }

      it.each<[string, (w: Awaited<ReturnType<typeof stillDown>>) => Promise<unknown>, boolean[]]>([
        ["before the next run", async () => {}, [true, true]],
        ["after the next run moved both", ({ w }) => runConfirmed(w), [false, false]],
        [
          "after the next run failed in the same way, and a third moved both",
          async ({ w, goDown, comeBack }) => {
            goDown();
            await runConfirmed(w);
            comeBack();
            await runConfirmed(w);
          },
          [false, false],
        ],
        [
          "after the next run moved the first alone, and a third the second",
          async ({ w, page }) => {
            w.drive.failMove = page;
            await runConfirmed(w);
            w.drive.failMove = null;
            await runConfirmed(w);
          },
          [false, false],
        ],
        [
          "after the next run moved both, and that move was undone alone",
          async ({ w, first }) => {
            await runConfirmed(w);
            await undoFiling(w, first);
          },
          [true, true],
        ],
      ])("is undone %s, and no run files it there", async (_, since, left) => {
        const world = await stillDown();
        const { w, first, inInbox } = world;
        await since(world);
        expect([chips(w).length, inInbox()]).toEqual([1, left]);
        await undoFiling(w, first, "first");
        expect([chips(w).length, inInbox()]).toEqual([0, [true, true]]);
        await isntFiledAgain(w, first);
      });
    });

    it("is named still when its own undo broke off before the line was cleared, and can be finished", async () => {
      const { w, scan, state } = await moveFailed();
      w.drive.failMove = null;
      await runConfirmed(w);
      const filing = [...(await logOf(w)).changes.values()].find((c) => c.targets.some((t) => t.kind === "cell"))!;
      const { writeCells } = w.sheets;
      w.sheets.writeCells = () => Promise.reject(new Error("Backend error"));
      await expect(undoFiling(w, scan, "first")).rejects.toThrow("Backend error");
      w.sheets.writeCells = writeCells;
      expect(state()).toEqual({ lines: 1, inInbox: false });
      expect((await whyKept(w, scan, "each"))[0]).toMatchObject({
        kind: "move of a filing",
        filing: { id: filing.id },
      });
      await undoOf(w, filing.id, scan);
      expect(state()).toEqual({ lines: 0, inInbox: true });
    });

    // Undo can't leave it so, but a person can, in Drive.
    it("has its scan moved again when that is back in the inbox and the line still points at it", async () => {
      const { w, scan, state } = await moveFailed();
      w.drive.failMove = null;
      await runConfirmed(w);
      Object.assign(
        w.drive.files.find((f) => f.id === scan)!,
        { folderId: inboxOf(w), parents: [inboxOf(w)] },
      );
      expect(state()).toEqual({ lines: 1, inInbox: true });
      expect((await runConfirmed(w)).outcome.counts).toEqual({ filed: 0, finished: 1 });
      expect(state()).toEqual({ lines: 1, inInbox: false });
    });
  });
});

describe("a filing undone before its scan was ever moved", () => {
  /** The line's write lands and its answer is lost, and the line can't be looked at again: the log has no move. */
  async function neverMoved(pages: 1 | 2) {
    const w = await stepWorld([BAKERY]);
    const first = addScan(w, "Page 1", {}, pages === 2 ? { pages: 2 } : {});
    if (pages === 2) addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
    const { writeCells, readCells } = w.sheets;
    w.sheets.writeCells = async (...args) => {
      await writeCells.apply(w.sheets, args);
      w.sheets.readCells = () => Promise.reject(new Error("Backend error"));
      throw new Error("Backend error");
    };
    await runConfirmed(w);
    Object.assign(w.sheets, { writeCells, readCells });
    const [[, onLine]] = chips(w) as [[string, string]];
    expect(isInInbox(w, first)).toBe(true);
    return { w, first, onLine };
  }

  it.each([1, 2] as const)("isn't filed there again (pages: %i)", async (pages) => {
    const { w, onLine, first } = await neverMoved(pages);
    await undoFiling(w, onLine);
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(itemOf(result.raise, first)).toEqual(["undone", ON_BAKERY]);
  });

  it("isn't filed there by its first page alone, once its pages were taken apart", async () => {
    const { w, onLine, first } = await neverMoved(2);
    await undoFiling(w, onLine);
    for (const stored of w.stored.values()) stored.decisions = {};
    await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(isInInbox(w, first)).toBe(true);
  });

  it.each([1, 2] as const)("says which scans it leaves once the next run moved them (pages: %i)", async (pages) => {
    const { w, first, onLine } = await neverMoved(pages);
    expect(await leftBy(w, onLine)).toEqual([]);
    await runConfirmed(w);
    const [left, ...others] = await leftBy(w, onLine);
    expect(others).toEqual([]);
    expect([left!.names.length, left!.canMoveBack]).toEqual([pages, true]);
    await undoFiling(w, onLine, "first");
    expect([chips(w), isInInbox(w, first)]).toEqual([[], false]);
    await undoOf(w, left!.movedBy.id, first);
    expect(isInInbox(w, first)).toBe(true);
  });

  it("isn't filed there when the next run had moved the scan, and both changes were undone", async () => {
    const { w, first } = await neverMoved(1);
    expect((await runConfirmed(w)).outcome.counts).toEqual({ filed: 0, finished: 1 });
    await undoFiling(w, first, "first");
    await undoFiling(w, first);
    await runConfirmed(w);
    expect(chips(w)).toEqual([]);
  });
});

describe("a scan in the inbox that a line points at already", () => {
  it("is moved to its month when a person linked it to a line it fits, and not filed on a second one", async () => {
    const w = await stepWorld([BAKERY, ["08.10.2026", "Example Bakery", "€13.40"]]);
    const scan = addScan(w, "Scan A", { kind: "invoice" });
    gridOf(w)[1]![RECEIPT] = chipTo(scan);
    const { result, outcome } = await runConfirmed(w);
    expect(chips(w).map(([line]) => line)).toEqual([`${OCTOBER} ${BAKERY.join(" ")}`]);
    expect([isInInbox(w, scan), outcome.counts, result.leftOut]).toEqual([false, { filed: 0, finished: 1 }, []]);
  });

  it.each<[string, Line, Partial<RawReading>, number | null]>([
    ["of another amount", ["06.10.2026", "Example Bakery", "€99.00"], {}, null],
    ["it fits, but it was paid in cash", BAKERY, { paidBy: "cash" }, null],
    ["it fits, but a person names another", BAKERY, {}, 3],
  ])("is left where it is when a person linked it to a line %s, and filed on no other", async (_, line, read, row) => {
    const w = await stepWorld([line, ["08.10.2026", "Example Bakery", "€13.40"]]);
    const scan = addScan(w, "Scan A", read, row === null ? {} : { target: { tab: OCTOBER, row } });
    gridOf(w)[1]![RECEIPT] = chipTo(scan);
    const { result } = await runConfirmed(w);
    expect(chips(w)).toHaveLength(1);
    expect(isInInbox(w, scan)).toBe(true);
    expect(result.leftOut).toEqual([{ fileId: scan, reason: "row-outside-month" }]);
  });

  it("is moved wherever a run had put it, and a line named for it since is a problem", async () => {
    const w = await stepWorld([["06.10.2026", "Example Bakery", "€20.00"], BOOKS]);
    const scan = addScan(w, "Scan A", {}, { target: { tab: OCTOBER, row: 2 } });
    w.drive.failMove = scan;
    await runConfirmed(w);
    w.drive.failMove = null;
    gridOf(w).splice(1, 0, bankLine(["01.10.2026", "Example Garage", "€8.00"]));
    // The line it named then has another number now; naming it again is no other line.
    expect((await runConfirmed(w, { dryRun: true })).result.problems).toEqual([]);
    w.stored.get(scan)!.decisions = { target: { tab: OCTOBER, row: 4 } };
    const { result, outcome } = await runConfirmed(w);
    expect(outcome.counts).toEqual({ filed: 0, finished: 1 });
    expect(result.problems).toEqual([expect.stringMatching(/October 2026 row 3, .*October 2026 row 4, wasn't used/)]);
    expect([isInInbox(w, scan), chips(w).length]).toEqual([false, 1]);
  });

  it("is moved where a run had put it, when only the line's vendor was changed since", async () => {
    const w = await stepWorld([["06.10.2026", "Example Bakery", "€20.00"], BOOKS]);
    const scan = addScan(w, "Scan A", {}, { target: { tab: OCTOBER, row: 2 } });
    w.drive.failMove = scan;
    await runConfirmed(w);
    w.drive.failMove = null;
    w.stored.get(scan)!.decisions = {};
    gridOf(w)[1]![1] = cell("Example Cafe");
    expect((await runConfirmed(w)).outcome.counts).toEqual({ filed: 0, finished: 1 });
    expect(isInInbox(w, scan)).toBe(false);
  });

  it("is left where it is when a person linked it to another line once its filing was undone", async () => {
    const w = await stepWorld([BAKERY, BOOKS]);
    const scan = addScan(w, "Scan A");
    await runConfirmed(w);
    await undoFiling(w, scan);
    gridOf(w)[2]![RECEIPT] = chipTo(scan);
    const { result, outcome } = await runConfirmed(w);
    expect([isInInbox(w, scan), chips(w).length, outcome.counts]).toEqual([true, 1, { filed: 0 }]);
    expect(result.leftOut).toEqual([{ fileId: scan, reason: "row-outside-month" }]);
  });

  it.each<[string, (w: StepWorld) => void]>([
    ["its own line's write was refused", (w) => void (w.sheets.throwOnTab = OCTOBER)],
    [
      "its month was never sent",
      (w) => {
        const read = w.sheets.readCells.bind(w.sheets);
        let reads = 0;
        w.sheets.readCells = async (title, range) => {
          // The scan store reads the tab first, then the run, then the run again before it writes.
          if (title === OCTOBER && ++reads === 3) throw new Error("Backend error");
          return read(title, range);
        };
      },
    ],
  ])("is left where it is when a person linked it to another line after %s", async (_, fail) => {
    const w = await stepWorld([BAKERY, BOOKS]);
    const scan = addScan(w, "Scan A");
    const { readCells } = w.sheets;
    await confirmLines(w);
    fail(w);
    expect((await runStep(w)).outcome.counts).toEqual({ filed: 0, notFiled: 1 });
    Object.assign(w.sheets, { throwOnTab: null, readCells });
    gridOf(w)[2]![RECEIPT] = chipTo(scan);
    const { result, outcome } = await runConfirmed(w);
    expect([isInInbox(w, scan), chips(w).length, outcome.counts]).toEqual([true, 1, { filed: 0 }]);
    expect(result.leftOut).toEqual([{ fileId: scan, reason: "row-outside-month" }]);
  });

  it.each([
    ["none of its pages moved", [true, true]],
    ["only its first page moved", [false, true]],
  ])("is left where it is, with its receipt, when a person moved the combined file's chip and %s", async (_, stays) => {
    const w = await stepWorld([BAKERY, BOOKS, ["08.10.2026", "Example Bakery", "€13.40"]]);
    const first = addScan(w, "Page 1", { kind: "invoice" }, { pages: 2, target: { tab: OCTOBER, row: 2 } });
    const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
    const stuck = [first, page].filter((_id, i) => stays[i]);
    const move = w.drive.moveFile.bind(w.drive);
    w.drive.moveFile = async (id, opts) => {
      if (stuck.includes(id)) throw new Error("Drive is down");
      return move(id, opts);
    };
    await runConfirmed(w);
    w.drive.moveFile = move;
    const grid = gridOf(w);
    [grid[1]![RECEIPT], grid[2]![RECEIPT]] = [grid[2]![RECEIPT]!, grid[1]![RECEIPT]!];
    const { result, outcome } = await runConfirmed(w);
    expect([stuck.map((id) => isInInbox(w, id)), chips(w).length]).toEqual([stuck.map(() => true), 1]);
    expect(outcome.counts).toEqual({ filed: 0 });
    expect(result.leftOut).toEqual([{ fileId: first, reason: "row-outside-month" }]);
  });

  it.each<[string, ScanDecisions]>([
    ["not for the program", { discarded: "Not business" }],
    ["on the sheet already", { onSheet: { tab: OCTOBER, row: 2 } }],
    ["paid with a personal card", { personalCard: "1111" }],
  ])("stays there, and the step goes on, once a person decided that it is %s", async (_, decisions) => {
    const w = await stepWorld([BAKERY, BOOKS]);
    const scan = addScan(w, "Scan A");
    w.drive.failMove = scan;
    await runConfirmed(w);
    w.drive.failMove = null;
    w.stored.get(scan)!.decisions = decisions;
    addScan(w, "Scan B", { vendor: "Example Books", amount: "€30.00", date: "19.10.2026" });
    expect((await runConfirmed(w)).outcome.counts).toEqual({ filed: 1 });
    expect([isInInbox(w, scan), chips(w).length]).toEqual([true, 2]);
  });

  it("stays there as a page a person put back", async () => {
    const w = await stepWorld([BAKERY]);
    const first = addScan(w, "Page 1", {}, { pages: 2 });
    const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
    await runConfirmed(w);
    for (const id of [page, first]) {
      Object.assign(
        w.drive.files.find((f) => f.id === id)!,
        { folderId: inboxOf(w), parents: [inboxOf(w)] },
      );
      expect((await runConfirmed(w)).outcome.counts).toEqual({ filed: 0 });
      expect([isInInbox(w, id), chips(w).length]).toEqual([true, 1]);
    }
  });

  it("is left out when it is a line of the Cash tab, and still counts as wanting a bank line", async () => {
    const w = await stepWorld([BAKERY]);
    const scan = addScan(w, "Scan A");
    const second = addScan(w, "Scan B", { vendor: "Example Garage" });
    const cash = ["03.10.2026", "Example Bakery", "€13.65", "", "CASH PAYMENT", ""].map((t) => cell(t));
    gridOf(w, "Cash").push([...cash, chipTo(scan)]);
    const stepped = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(stepped.result.leftOut).toEqual([{ fileId: scan, reason: "row-outside-month" }]);
    expect(linesSaid(stepped)).toEqual([
      "0 receipts filed",
      "1 receipt left out: Already on a line of the sheet, though still in the inbox",
    ]);
    expect(itemOf(stepped.result.raise, second)).toEqual(["clash", ON_BAKERY]);
  });
});
