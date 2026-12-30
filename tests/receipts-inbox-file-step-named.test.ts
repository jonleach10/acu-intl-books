// Filing receipts as a step of a run: only on the bank line a person named, wherever that line is by now, and once, whatever
// stops the step or changes under it. Synthetic data only.

import { describe, expect, it } from "vitest";
import { formatDate, parseDate } from "../src/shared/dates";
import type { RowSubject } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import { fileIdIn } from "../src/shared/log/format";
import type { ReceiptItem } from "../src/tools/receipts-inbox/items";
import type { RawReading } from "../src/tools/receipts-inbox/manifest";
import type { LoadedScans } from "../src/tools/receipts-inbox/scans";
import { readStored } from "../src/tools/receipts-inbox/stored-scan";
import {
  addScan,
  bankLine,
  chips,
  confirmLines,
  DriveScans,
  isInInbox,
  type Line,
  linesSaid,
  logOf,
  OCTOBER,
  runStep,
  type StepWorld,
  stepWorld,
  undoFiling,
} from "./helpers/file-step-world";
import { folderPaths } from "./helpers/scan-files";

const UNSURE = [...KINDS.values()].find((k) => k.name === "Unsure Match")!.number;
const BAKERY: Line = ["06.10.2026", "Example Bakery", "€13.40"];
const LATER_BAKERY: Line = ["08.10.2026", "Example Bakery", "€13.40"];
const GARAGE: Line = ["01.10.2026", "Example Garage", "€8.00"];
const BOOKS: Line = ["20.10.2026", "Example Books", "€30.00"];
const BOOKS_READ = { vendor: "Example Books", amount: "€30.00", date: "19.10.2026" };
const ON_BAKERY: RowSubject = { type: "row", tab: OCTOBER, date: parseDate("06.10.2026"), cents: 1340, place: 1 };

const words = (line: Line): string => `${OCTOBER} ${line.join(" ")}`;
const gridOf = (w: StepWorld) => w.sheets.tab(OCTOBER).grid;
const lineWords = (s: RowSubject): string => `${formatDate(s.date)} ${s.cents} #${s.place}`;
const told = (items: readonly ReceiptItem[]) =>
  items.map((i) => [i.fileId, i.kind, i.reason, i.linesAs, ...i.lines.map(lineWords)]);

/** The store, with something that happens just after the step's load. */
class ThenChanged extends DriveScans {
  constructor(
    w: StepWorld,
    private readonly change: () => void,
  ) {
    super(w);
  }
  override async load(): Promise<LoadedScans> {
    const scans = await super.load();
    this.change();
    return scans;
  }
}

function twoPages(w: StepWorld, read: Partial<RawReading> = {}) {
  const first = addScan(w, "Page 1", read, { pages: 2 });
  const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
  return { first, page };
}

describe("a receipt nobody named a line for", () => {
  it("is never filed, also when one line alone fits it: it is an Unsure Match that names the line, run after run", async () => {
    const w = await stepWorld([BAKERY, BOOKS]);
    const scan = addScan(w, "Scan A");
    const { first } = twoPages(w, BOOKS_READ);
    for (let run = 0; run < 2; run++) {
      const { result, outcome } = await runStep(w);
      expect([chips(w), w.drive.moves, w.drive.uploads, outcome.counts]).toEqual([[], [], [], { filed: 0 }]);
      expect(told(result.raise)).toEqual([
        [first, UNSURE, "confirm?", "choice", "20.10.2026 3000 #1"],
        [scan, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"],
      ]);
    }
  });

  it("is filed there once the admin names it", async () => {
    const w = await stepWorld([BAKERY]);
    const scan = addScan(w, "Scan A");
    await confirmLines(w);
    expect((await runStep(w)).result.raise).toEqual([]);
    expect(chips(w)).toEqual([[words(BAKERY), scan]]);
  });

  it("is still told as a copy when the month holds the same content", async () => {
    const w = await stepWorld([BAKERY, BOOKS]);
    addScan(w, "Scan A");
    await confirmLines(w);
    await runStep(w);
    const again = addScan(w, "Scan B", BOOKS_READ, {}, "Scan A");
    expect(told((await runStep(w)).result.raise)).toEqual([
      [again, expect.any(Number), "duplicate", "copy", "06.10.2026 1340 #1"],
    ]);
  });
});

describe("a receipt whose named line", () => {
  it.each<[string, Line[], Partial<RawReading>, string[]]>([
    ["another line fits it", [LATER_BAKERY], {}, ["08.10.2026 1340 #1"]],
    [
      "two others fit it",
      [LATER_BAKERY, ["09.10.2026", "Example Bakery", "€13.40"]],
      {},
      ["08.10.2026 1340 #1", "09.10.2026 1340 #1"],
    ],
    ["nothing fits it", [BOOKS], {}, []],
    ["it was paid in cash", [LATER_BAKERY], { paidBy: "cash" }, []],
  ])("is gone from the sheet goes back to the person, who is told so: %s", async (_, lines, read, offered) => {
    const w = await stepWorld(lines);
    const scan = addScan(w, "Scan A", read);
    w.confirmed.set(scan, ON_BAKERY);
    for (let run = 0; run < 2; run++) {
      const { result, outcome } = await runStep(w);
      expect([chips(w), isInInbox(w, scan), outcome.counts]).toEqual([[], true, { filed: 0 }]);
      expect(told(result.raise)).toEqual([[scan, UNSURE, "line-gone", "choice", ...offered]]);
    }
  });

  it("goes while the step runs isn't filed on the line that has its row now", async () => {
    const w = await stepWorld([BAKERY, LATER_BAKERY]);
    const scan = addScan(w, "Scan A");
    w.confirmed.set(scan, ON_BAKERY);
    const { result } = await runStep(w, { scans: new ThenChanged(w, () => void gridOf(w).splice(1, 1)) });
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([[scan, UNSURE, "line-gone", "choice", "08.10.2026 1340 #1"]]);
  });

  it("moves while the step runs is filed on that line, not on the one in its old row", async () => {
    const w = await stepWorld([BAKERY]);
    const scan = addScan(w, "Scan A");
    w.confirmed.set(scan, ON_BAKERY);
    const insert = () => void gridOf(w).splice(1, 0, bankLine(GARAGE));
    await runStep(w, { scans: new ThenChanged(w, insert) });
    expect(chips(w)).toEqual([[words(BAKERY), scan]]);
  });
});

describe("the other Mac changing a scan after the step's load", () => {
  it.each(["the receipt's only page", "its first page", "its second page"])(
    "keeps the receipt off its line when it is %s",
    async (which) => {
      const w = await stepWorld([BAKERY]);
      const pages = which === "the receipt's only page" ? null : twoPages(w);
      const main = pages?.first ?? addScan(w, "Scan A");
      const changed = which === "its second page" ? pages!.page : main;
      w.confirmed.set(main, ON_BAKERY);
      const change = (): void => {
        const file = w.drive.files.find((f) => f.id === changed)!;
        file.properties = { ...file.properties, "scan.personalCard": "1111" };
      };
      const stepped = await runStep(w, { scans: new ThenChanged(w, change) });
      expect([chips(w), w.drive.moves, w.drive.uploads]).toEqual([[], [], []]);
      expect(linesSaid(stepped)).toEqual(["0 receipts filed", "1 receipt not filed: The next run tries again"]);
    },
  );
});

describe("a step stopped at any of its writes", () => {
  const WRITES = ["upload", "moveFile", "createFolder", "setProperties"] as const;

  /** From its `at`th write on, nothing gets through any more; that write itself lands or not. Gives the writes made. */
  function stopAt(w: StepWorld, at: number, lands: boolean): { made: () => number; mend: () => void } {
    let made = 0;
    const undo: (() => void)[] = [];
    const wrap = <T extends object>(port: T, name: keyof T): void => {
      const real = port[name] as (...args: unknown[]) => Promise<unknown>;
      port[name] = (async (...args: unknown[]) => {
        made++;
        if (made < at) return real.apply(port, args);
        if (made === at && lands) await real.apply(port, args);
        throw new Error("Stopped");
      }) as T[keyof T];
      undo.push(() => void (port[name] = real as T[keyof T]));
    };
    for (const name of WRITES) wrap(w.drive, name);
    wrap(w.sheets, "writeCells");
    return { made: () => made, mend: () => undo.forEach((u) => u()) };
  }

  async function world() {
    const w = await stepWorld([BAKERY, BOOKS, LATER_BAKERY, ["21.10.2026", "Example Books", "€30.00"]]);
    const single = addScan(w, "Scan A");
    const { first, page } = twoPages(w, BOOKS_READ);
    w.confirmed.set(single, ON_BAKERY);
    w.confirmed.set(first, { ...ON_BAKERY, date: parseDate("20.10.2026"), cents: 3000 });
    return { w, single, first, page };
  }

  it("files each receipt once, on its own line, when it runs again", { timeout: 60_000 }, async () => {
    const whole = await world();
    const { made } = stopAt(whole.w, Infinity, true);
    await runStep(whole.w);
    expect(made()).toBeGreaterThan(5);

    for (let at = 1; at <= made(); at++) {
      for (const lands of [true, false]) {
        const { w, single, first, page } = await world();
        const { mend } = stopAt(w, at, lands);
        await runStep(w).catch(() => undefined);
        mend();
        await runStep(w);
        const { result } = await runStep(w);
        const where = `write ${at}, ${lands ? "landed" : "not landed"}`;
        const on = new Map(chips(w));
        expect([...on.keys()].sort(), where).toEqual([words(BAKERY), words(BOOKS)].sort());
        expect(chips(w), where).toHaveLength(2);
        expect(on.get(words(BAKERY)), where).toBe(single);
        expect(Buffer.from(w.drive.bytes.get(on.get(words(BOOKS))!)!).toString(), where).toBe("Page 1Page 2");
        expect(
          [single, first, page].filter((id) => isInInbox(w, id)),
          where,
        ).toEqual([]);
        expect([result.raise, result.leftOut], where).toEqual([[], []]);
      }
    }
  });
});

describe("a write of the step", () => {
  it("has its rows in the log before Google gets it, one for each stored value too", async () => {
    const w = await stepWorld([BAKERY]);
    const { first } = twoPages(w);
    w.confirmed.set(first, ON_BAKERY);
    const seen: string[] = [];
    const rows = async () => [...(await logOf(w)).changes.values()].flatMap((c) => c.rows);
    const { upload, moveFile } = w.drive;
    const { writeCells } = w.sheets;
    const logged = async (kind: string, id: string, properties: Record<string, string> = {}): Promise<void> => {
      const of = (await rows()).filter((r) => r.what.endsWith(`(${id})`));
      expect(of.map((r) => r.kind)).toContain(kind);
      expect(Object.keys(properties)).not.toEqual([]);
      expect(of.map((r) => r.column)).toEqual(expect.arrayContaining(Object.keys(properties)));
      seen.push(kind);
    };
    w.drive.upload = async (opts) => {
      await logged("file uploaded", opts.id!, opts.properties);
      return upload.call(w.drive, opts);
    };
    w.drive.moveFile = async (id, opts) => {
      await logged("file moved", id, opts.properties);
      return moveFile.call(w.drive, id, opts);
    };
    w.sheets.writeCells = async (...args) => {
      const combined = w.drive.uploads[0]!.id!;
      expect((await rows()).filter((r) => fileIdIn(r.newExact) === combined)).toHaveLength(1);
      seen.push("cell");
      return writeCells.apply(w.sheets, args);
    };
    expect((await runStep(w)).result.problems).toEqual([]);
    expect(seen).toEqual(["file uploaded", "cell", "file moved", "file moved"]);
  });
});

describe("the undo of a filing", () => {
  it.each([1, 2] as const)("puts back what each scan's file stored (pages: %i)", async (count) => {
    const w = await stepWorld([BAKERY]);
    const ids = count === 1 ? [addScan(w, "Scan A")] : Object.values(twoPages(w));
    w.confirmed.set(ids[0]!, ON_BAKERY);
    await new DriveScans(w).load();
    const stored = () => ids.map((id) => readStored(w.drive.files.find((f) => f.id === id)!.properties ?? {}).stored);
    const before = stored();
    await runStep(w);
    expect(stored()).not.toEqual(before);
    await undoFiling(w, ids[0]!);
    expect(stored()).toEqual(before);
    expect([chips(w), ids.filter((id) => isInInbox(w, id))]).toEqual([[], ids]);
  });
});

describe("what the step can't look at", () => {
  it("counts and names a scan a newer version of the app saved, and none that is filed", async () => {
    const w = await stepWorld([BAKERY]);
    const [inbox, october] = [folderPaths(w)[0]!, folderPaths(w)[10]!];
    expect([inbox[0], october[0]]).toEqual(["inbox", "month"]);
    const put = (path: string[], name: string) => {
      const file = w.drive.putFile(w.drive.addPath(path), name, Buffer.from(name));
      file.properties = { "scan.somethingNew": "yes" };
      return file.id;
    };
    const held = put(inbox[1], "New scan.pdf");
    put(october[1], "Example Bakery.pdf");
    const stepped = await runStep(w, { open: [{ kind: UNSURE, fileId: held }] });
    expect(linesSaid(stepped)).toEqual([
      "0 receipts filed",
      "1 receipt left out: Saved by a newer version of the app. Update the app on this Mac: New scan.pdf",
    ]);
    expect(stepped.outcome.counts).toEqual({ filed: 0, laterVersion: 1 });
    expect(stepped.result).toMatchObject({
      raise: [],
      settle: [],
      leftOut: [{ fileId: held, reason: "later-version" }],
    });
  });

  it("refuses to run for a year whose scans the store doesn't read, and files nothing", async () => {
    const w = await stepWorld([BAKERY]);
    w.confirmed.set(addScan(w, "Scan A"), ON_BAKERY);
    await expect(runStep(w, { years: [2026, 2027] })).rejects.toThrow(
      "No receipt was filed: The app can't read the receipts of 2027 yet. Call support.",
    );
    expect([chips(w), w.drive.moves]).toEqual([[], []]);
  });
});
