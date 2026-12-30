// Filing receipts as a step of a run (file-step.ts), on the fakes, through the write path, with undos the app's own code
// makes. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatDate } from "../src/shared/dates";
import type { RowSubject } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import { DRIVE_METHODS } from "../src/shared/write-path/drive";
import { SHEETS_METHODS } from "../src/shared/write-path/run";
import { cell } from "../src/sandbox/fakes/sheets";
import type { ReceiptItem } from "../src/tools/receipts-inbox/items";
import type { LoadedScans, ScanDecisions } from "../src/tools/receipts-inbox/scans";
import { contentMark, NOTHING_STORED, readStored } from "../src/tools/receipts-inbox/stored-scan";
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
  NOVEMBER,
  OCTOBER,
  runConfirmed,
  runStep,
  type StepWorld,
  stepWorld,
  undoFiling,
} from "./helpers/file-step-world";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const kind = (name: string): number => [...KINDS.values()].find((k) => k.name === name)!.number;
const UNSURE = kind("Unsure Match");
const NO_ROW = kind("Receipt With No Row");

const BAKERY: Line = ["06.10.2026", "Example Bakery", "€13.40"];
const words = (line: Line, tab = OCTOBER): string => `${tab} ${line.join(" ")}`;
const lineWords = (s: RowSubject): string => `${s.tab} ${formatDate(s.date)} ${s.cents} #${s.place}`;
const told = (items: readonly ReceiptItem[]) =>
  items.map((i) => ({ fileId: i.fileId, kind: i.kind, reason: i.reason, lines: i.lines.map(lineWords) }));
const undoneItem = (fileId: string, ...lines: string[]) => ({ fileId, kind: UNSURE, reason: "undone", lines });
const gridOf = (w: StepWorld, tab = OCTOBER) => w.sheets.tab(tab).grid;

/** A receipt the step filed on its line, and the admin's undo of it. */
async function undone(lines: Line[] = [BAKERY], decisions: ScanDecisions = {}) {
  const w = await stepWorld(lines);
  const scan = addScan(w, "Scan 0001", {}, decisions);
  await runConfirmed(w);
  expect(chips(w).map(([, id]) => id)).toEqual([scan]);
  const [[line]] = chips(w) as [[string, string]];
  await undoFiling(w, scan);
  expect(chips(w)).toEqual([]);
  return { w, scan, line };
}

describe("the step", () => {
  it("files a receipt on its line, says so, and gives no item for it", async () => {
    const w = await stepWorld([BAKERY]);
    const scan = addScan(w, "Scan 0001");
    const stepped = await runConfirmed(w, { open: [{ kind: NO_ROW, fileId: scan }] });

    expect(stepped.outcome).toMatchObject({ outcome: "finished", counts: { filed: 1 } });
    expect(stepped.events[0]).toMatchObject({ type: "step", name: "Filing receipts" });
    expect(linesSaid(stepped)).toEqual(["1 receipt filed"]);
    expect(chips(w)).toEqual([[words(BAKERY), scan]]);
    expect(stepped.result).toEqual({
      raise: [],
      settle: [{ kind: NO_ROW, fileId: scan, how: "Filed in a run" }],
      leftOut: [],
      problems: [],
    });
  });

  it("makes each filing one Change", async () => {
    const other: Line = ["12.10.2026", "Example Books", "€30.00"];
    const w = await stepWorld([BAKERY, other]);
    addScan(w, "Scan 0001");
    addScan(w, "Scan 0002", { vendor: "Example Books", amount: "€30.00", date: "12.10.2026" });
    expect(linesSaid(await runConfirmed(w))).toEqual(["2 receipts filed"]);
    const changes = [...(await logOf(w)).changes.values()].filter((c) => c.rows.some((r) => r.kind === "file moved"));
    // The last is the mark that the file is a scan.
    const targets = ["cell", "file", "property"];
    expect(changes.map((c) => [c.why, c.targets.map((t) => t.kind)])).toEqual([
      ["Filed: the row named for it", targets],
      ["Filed: the row named for it", targets],
    ]);
  });

  it("begins no new filing once the lock is lost", async () => {
    const w = await stepWorld([BAKERY]);
    const scan = addScan(w, "Scan 0001");
    const { outcome } = await runConfirmed(w, { shouldStop: () => true });
    expect(outcome.counts).toEqual({ filed: 0 });
    expect([chips(w), isInInbox(w, scan)]).toEqual([[], true]);
  });

  it("gives what failed to its caller, and says none of its text in a line", async () => {
    const w = await stepWorld([BAKERY]);
    const scan = addScan(w, "Scan 0001");
    w.drive.failMove = scan;
    const stepped = await runConfirmed(w);
    expect(stepped.result.problems).toEqual([expect.stringContaining("moving the file failed (Drive is down)")]);
    expect(linesSaid(stepped)).toEqual([
      "0 receipts filed",
      "1 receipt on a bank line, but still in the inbox: The next run moves it out",
    ]);
  });
});

describe("a preview", () => {
  it("counts the same receipts and calls nothing that writes", async () => {
    const setUp = async () => {
      const w = await stepWorld([BAKERY, ["20.10.2026", "Example Books", "€30.00"]]);
      const page = addScan(w, "Page 2", {}, { partOf: { fileId: "file-of-page-1", place: 2 } });
      const first = addScan(w, "Page 1", {}, { pages: 2 });
      w.stored.get(page)!.decisions.partOf!.fileId = first;
      addScan(w, "Scan 0003", { vendor: "Example Books", amount: "€30.00", date: "19.10.2026" });
      addScan(w, "Scan 0004", { amount: "€99.00" });
      await confirmLines(w);
      return w;
    };
    const w = await setUp();
    // The test's store puts the readings and decisions on the files as it first looks.
    await new DriveScans(w).load();
    const refuse = (port: object, methods: Record<string, "read" | "write">) => {
      for (const [name, place] of Object.entries(methods))
        if (place === "write")
          Object.assign(port, { [name]: () => Promise.reject(new Error(`A preview called ${name}`)) });
    };
    refuse(w.drive, DRIVE_METHODS);
    refuse(w.sheets, SHEETS_METHODS);
    const state = () => JSON.stringify([w.sheets.tabs, w.drive.files, w.drive.folders]);
    const before = state();
    const preview = await runStep(w, { dryRun: true });
    expect(state()).toBe(before);
    expect(linesSaid(preview)).toEqual(["Would file 2 receipts"]);

    const live = await runStep(await setUp());
    expect(live.outcome.counts).toEqual({ filed: 2 });
    expect(preview.outcome.counts).toEqual(live.outcome.counts);
    expect(preview.result).toEqual(live.result);
  });
});

describe("a receipt an undo took off a bank line", () => {
  it("isn't filed there again: it becomes an Unsure Match that names the line, run after run", async () => {
    const { w, scan } = await undone();
    for (let run = 0; run < 2; run++) {
      const stepped = await runConfirmed(w);
      expect(chips(w)).toEqual([]);
      expect(isInInbox(w, scan)).toBe(true);
      expect(told(stepped.result.raise)).toEqual([undoneItem(scan, `${OCTOBER} 06.10.2026 1340 #1`)]);
      expect(linesSaid(stepped)).toEqual(["0 receipts filed"]);
    }
    expect(told((await runConfirmed(w, { dryRun: true })).result.raise)).toHaveLength(1);
  });

  it("isn't filed there when rows were inserted above", async () => {
    const { w, scan } = await undone();
    gridOf(w).splice(1, 0, bankLine(["01.10.2026", "Example Books", "€8.00"]), bankLine(["", "", ""]));
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([undoneItem(scan, `${OCTOBER} 06.10.2026 1340 #1`)]);
  });

  it("isn't filed there when the line moved to another month's tab", async () => {
    const { w, scan } = await undone();
    gridOf(w, NOVEMBER).push(...gridOf(w).splice(1, 1));
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([undoneItem(scan, `${NOVEMBER} 06.10.2026 1340 #1`)]);
  });

  it("isn't filed on either of two lines that look the same, and names both", async () => {
    const { w, scan } = await undone();
    gridOf(w).splice(1, 0, bankLine(BAKERY));
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([
      undoneItem(scan, `${OCTOBER} 06.10.2026 1340 #1`, `${OCTOBER} 06.10.2026 1340 #2`),
    ]);
  });

  it.each<[string, Line]>([
    ["vendor", ["06.10.2026", "Example Bakery GmbH", "€13.40"]],
    ["date", ["07.10.2026", "Example Bakery", "€13.40"]],
  ])("isn't filed there when the line's %s was typed over, and is counted as not found", async (_, edited) => {
    const { w, scan } = await undone();
    gridOf(w)[1] = bankLine(edited);
    const stepped = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(stepped.result.raise)).toEqual([undoneItem(scan, expect.stringContaining("1340 #1") as string)]);
    expect(stepped.outcome.counts).toEqual({ filed: 0, undoneNotFound: 1 });
    expect(linesSaid(stepped)).toEqual([
      "0 receipts filed",
      "1 receipt not filed again after an undo: The bank line can't be found",
    ]);
  });

  it("isn't put on another line that fits, but names it beside the one it came off", async () => {
    const { w, scan } = await undone();
    gridOf(w).push(bankLine(["08.10.2026", "Example Bakery", "€13.40"]));
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([
      undoneItem(scan, `${OCTOBER} 06.10.2026 1340 #1`, `${OCTOBER} 08.10.2026 1340 #1`),
    ]);
  });

  it("isn't filed there by the name a person gave before the undo, also on a line of another amount", async () => {
    const { w, scan } = await undone([["06.10.2026", "Example Bakery", "€20.00"]], {
      target: { tab: OCTOBER, row: 2 },
    });
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([undoneItem(scan, `${OCTOBER} 06.10.2026 2000 #1`)]);
  });

  it("waits for the bank when its line is gone and no other fits", async () => {
    const { w, scan } = await undone();
    gridOf(w).splice(1, 1);
    const { result, outcome } = await runConfirmed(w);
    expect(told(result.raise)).toEqual([{ fileId: scan, kind: NO_ROW, reason: "waiting", lines: [] }]);
    expect(outcome.counts).toEqual({ filed: 0, undoneNotFound: 1 });
  });

  it("isn't filed there by a second scan of it", async () => {
    const { w, scan } = await undone();
    const second = addScan(w, "Scan 0002");
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    const line = `${OCTOBER} 06.10.2026 1340 #1`;
    expect(told(result.raise)).toEqual(expect.arrayContaining([undoneItem(scan, line), undoneItem(second, line)]));
  });

  it("isn't filed there by a second scan of it once the first is set aside", async () => {
    const { w, scan } = await undone();
    w.stored.get(scan)!.decisions = { discarded: "Not business" };
    const second = addScan(w, "Scan 0002");
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([undoneItem(second, `${OCTOBER} 06.10.2026 1340 #1`)]);
  });

  it("leaves the line to another receipt that fits it", async () => {
    const { w, scan, line } = await undone();
    const other = addScan(w, "Scan 0002", { vendor: "Example Garage" });
    const { outcome } = await runConfirmed(w);
    expect(outcome.counts).toEqual({ filed: 1 });
    expect(chips(w)).toEqual([[line, other]]);
    expect(isInInbox(w, scan)).toBe(true);
  });

  it("isn't filed there as a page of another receipt", async () => {
    const { w, scan } = await undone();
    const first = addScan(w, "Page 1", {}, { pages: 2 });
    w.stored.get(scan)!.decisions = { partOf: { fileId: first, place: 2 } };
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([undoneItem(first, `${OCTOBER} 06.10.2026 1340 #1`)]);
  });

  it("isn't filed there with its pages, when it had more than one", async () => {
    const w = await stepWorld([BAKERY]);
    const first = addScan(w, "Page 1", {}, { pages: 2 });
    const page = addScan(w, "Page 2", {}, { partOf: { fileId: first, place: 2 } });
    await runConfirmed(w);
    expect(chips(w)).toHaveLength(1);
    await undoFiling(w, first);
    expect([first, page].every((id) => isInInbox(w, id))).toBe(true);
    const uploads = w.drive.uploads.length;
    const { result } = await runConfirmed(w);
    expect([chips(w), w.drive.uploads.length]).toEqual([[], uploads]);
    expect(told(result.raise)).toEqual([undoneItem(first, `${OCTOBER} 06.10.2026 1340 #1`)]);
  });

  /** A small seeded generator (mulberry32), so a case that fails can be run again. */
  const random = (seed: number) => {
    let a = seed;
    return (n: number): number => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
    };
  };

  it(
    "is never on any line by itself, whatever a person did to the sheet since: 100 random sheets",
    { timeout: 30_000 },
    async () => {
      let asked = 0;
      for (let seed = 1; seed <= 100; seed++) {
        const int = random(seed);
        const { w, scan } = await undone();
        const others = 1 + int(3);
        for (let i = 0; i < others; i++)
          addScan(w, `Other ${i}`, { amount: int(2) === 0 ? "€13.40" : "€9.00", date: `0${4 + int(3)}.10.2026` });
        for (let i = 1 + int(5); i > 0; i--) {
          const [from, to] = int(2) === 0 ? [OCTOBER, NOVEMBER] : [NOVEMBER, OCTOBER];
          const grid = gridOf(w, from);
          const at = 1 + int(Math.max(1, grid.length - 1));
          const act = int(5);
          if (act === 0) grid.splice(at, 0, bankLine(BAKERY));
          else if (act === 1) grid.splice(1, 0, bankLine([`0${5 + int(4)}.10.2026`, "Example Bakery", "€9.00"]));
          else if (act === 2) gridOf(w, to).push(...grid.splice(at, 1));
          else if (act === 3) grid.splice(1, grid.length, ...grid.slice(1).reverse());
          else if (grid[at]) grid[at][int(2)] = int(2) === 0 ? cell("07.10.2026") : cell("Example Bakery");
        }
        const { result } = await runConfirmed(w);
        expect(isInInbox(w, scan), `sheet ${seed}`).toBe(true);
        expect(
          chips(w).filter(([, id]) => id === scan),
          `sheet ${seed}`,
        ).toEqual([]);
        const item = result.raise.find((i) => i.fileId === scan);
        expect(item, `sheet ${seed}`).toBeDefined();
        if (item!.reason === "undone") asked++;
      }
      expect(asked).toBeGreaterThan(50);
    },
  );
});

describe("a reading made from the scan's own text", () => {
  const OWN_TEXT = "Read from its own text";
  const OTHER: Line = ["06.10.2026", "Example Garage", "€13.40"];

  it.each([
    ["its own text", { note: OWN_TEXT }],
    ["Drive's OCR", { note: "Read from Drive's OCR text" }],
    ["an invoice's own text", { note: OWN_TEXT, kind: "invoice" as const }],
  ])("from %s: the one line of its amount is another vendor's, so it is an Unsure Match", async (_, read) => {
    const w = await stepWorld([OTHER]);
    const scan = addScan(w, "Scan 0001", read);
    const { result } = await runConfirmed(w);
    expect(chips(w)).toEqual([]);
    expect(told(result.raise)).toEqual([
      { fileId: scan, kind: UNSURE, reason: "vendor-disagrees", lines: [`${OCTOBER} 06.10.2026 1340 #1`] },
    ]);
  });

  it("isn't filed on a vendor whose letters only happen to be inside its own", async () => {
    const w = await stepWorld([["06.10.2026", "T&E", "€13.40"]]);
    addScan(w, "Scan 0001", { vendor: "Café Muster", note: OWN_TEXT, kind: "invoice" });
    await runConfirmed(w);
    expect(chips(w)).toEqual([]);
  });

  it("files itself on its own vendor's line", async () => {
    const w = await stepWorld([OTHER, BAKERY]);
    const scan = addScan(w, "Scan 0001", { note: OWN_TEXT });
    await runConfirmed(w);
    expect(chips(w)).toEqual([[words(BAKERY), scan]]);
  });

  it("is held to that alone: any other reading files on the one line of its amount, as before", async () => {
    const w = await stepWorld([OTHER]);
    const scan = addScan(w, "Scan 0001", { note: "Typed by the admin" });
    await runConfirmed(w);
    expect(chips(w)).toEqual([[words(OTHER), scan]]);
  });
});

describe("a receipt of several pages", () => {
  async function twoPages() {
    const w = await stepWorld([BAKERY, ["20.10.2026", "Example Books", "€30.00"]]);
    const first = addScan(w, "Page 1", {}, { pages: 2 });
    const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
    const single = addScan(w, "Scan 0003", { vendor: "Example Books", amount: "€30.00", date: "19.10.2026" });
    return { w, first, page, single };
  }
  const contentOf = (w: StepWorld, id: string) => Buffer.from(w.drive.bytes.get(id)!).toString();

  it("is filed as one file, with every page fetched to this Mac first", async () => {
    const { w } = await twoPages();
    expect(w.ports.disk.files.size).toBe(0);
    const { outcome } = await runConfirmed(w);
    expect(outcome.counts).toEqual({ filed: 2 });
    const [, combined] = chips(w).find(([line]) => line === words(BAKERY))!;
    expect(contentOf(w, combined)).toBe("Page 1Page 2");
  });

  it("puts the reading on the combined file, and nothing about its pages; the pages keep their own", async () => {
    const { w, first, page } = await twoPages();
    await confirmLines(w);
    await new DriveScans(w).load();
    const fileOf = (id: string) => w.drive.files.find((f) => f.id === id)!;
    const storedOn = (id: string) => readStored(fileOf(id).properties ?? {}).stored;
    const before = [first, page].map(storedOn);
    await runConfirmed(w);
    const [, combined] = chips(w).find(([line]) => line === words(BAKERY))!;
    expect(storedOn(combined)).toEqual({
      ...NOTHING_STORED,
      is: "combined",
      reading: { ...before[0]!.reading, content: contentMark(fileOf(combined).md5Checksum!) },
    });
    expect([first, page].map(storedOn)).toEqual(before.map((stored) => ({ ...stored, is: "scan" })));
    const change = [...(await logOf(w)).changes.values()].find((c) =>
      c.targets.some((t) => t.kind === "file" && t.id === combined),
    )!;
    const files = change.targets.flatMap((t) => (t.kind === "file" ? [t.id] : []));
    expect(files.sort()).toEqual([combined, first, page].sort());
    const written = change.rows.filter((r) => r.kind === "file properties").map((r) => r.column);
    expect(written.sort()).toEqual(["reading.is", "reading.v", "scan.is", "scan.is", "scan.is", "scan.v"]);
  });

  it("is left out whole when a page can't be fetched, with the reason, and the rest is filed", async () => {
    const { w, first, page, single } = await twoPages();
    class PageGone extends DriveScans {
      override async localFile(entry: Parameters<DriveScans["localFile"]>[0]): Promise<string> {
        if (entry.fileId === page) throw new Error("Drive is down");
        return super.localFile(entry);
      }
    }
    const stepped = await runConfirmed(w, { scans: new PageGone(w), open: [{ kind: NO_ROW, fileId: first }] });
    expect(chips(w).map(([, id]) => id)).toEqual([single]);
    expect([first, page].every((id) => isInInbox(w, id))).toBe(true);
    expect(w.drive.uploads).toEqual([]);
    expect(stepped.result).toEqual({
      raise: [],
      settle: [],
      leftOut: [{ fileId: first, reason: "page-not-here" }],
      problems: ["Page 1.pdf: Drive is down"],
    });
    expect(linesSaid(stepped)).toEqual([
      "1 receipt filed",
      "1 receipt left out: A page couldn't be fetched from Drive",
    ]);
  });

  it("is left out when the store can't tell its pages, and neither page is filed alone", async () => {
    const { w, first, page, single } = await twoPages();
    w.stored.get(page)!.decisions = { partOf: { fileId: "gone-1", place: 2 } };
    const stepped = await runConfirmed(w);
    expect(chips(w).map(([, id]) => id)).toEqual([single]);
    expect(stepped.result.leftOut).toEqual(
      expect.arrayContaining([
        { fileId: first, reason: "pages-missing" },
        { fileId: page, reason: "page-unlinked" },
      ]),
    );
    expect(linesSaid(stepped)).toEqual([
      "1 receipt filed",
      "1 receipt left out: Nothing says which receipt a page belongs to",
      "1 receipt left out: Some of the pages are missing",
    ]);
  });
});

describe("on the app's scan store", () => {
  const TWO_PAGES = { pages: 2 };

  it("the next load has the receipt filed, its pages joined, and no scan for the combined file", async () => {
    const w = await stepWorld([BAKERY]);
    const first = addScan(w, "Page 1", {}, TWO_PAGES);
    const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
    await runConfirmed(w);
    const { manifest, notes } = await new DriveScans(w).load();
    expect(notes).toEqual([]);
    expect(manifest.entries.map((e) => [e.fileId, e.status, e.parts?.length]).sort()).toEqual(
      [
        [first, "filed", 1],
        [page, "filed", undefined],
      ].sort(),
    );
  });

  it("the combined file isn't taken for a scan when none of its pages moved", async () => {
    const w = await stepWorld([BAKERY]);
    const first = addScan(w, "Page 1", {}, TWO_PAGES);
    const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
    w.drive.moveFile = () => Promise.reject(new Error("Drive is down"));
    await runConfirmed(w);
    expect(chips(w)).toHaveLength(1);
    const { manifest } = await new DriveScans(w).load();
    expect(manifest.entries.map((e) => e.fileId).sort()).toEqual([first, page].sort());
  });

  it("changes none of its load's own entries, so a named line it doesn't use stays stored", async () => {
    const { w, scan } = await undone([BAKERY], { target: { tab: OCTOBER, row: 2 } });
    const loads: { scans: LoadedScans; before: unknown }[] = [];
    class Watched extends DriveScans {
      override async load(): Promise<LoadedScans> {
        const scans = await super.load();
        loads.push({ scans, before: structuredClone(scans.manifest) });
        return scans;
      }
    }
    await runConfirmed(w, { scans: new Watched(w) });
    const [{ scans, before }] = loads as [(typeof loads)[number]];
    expect([loads.length, scans.manifest]).toEqual([1, before]);
    expect(scans.manifest.entries.find((e) => e.fileId === scan)!.target).toEqual({ tab: OCTOBER, row: 2 });
  });

  it("moves no page of a receipt when the other Mac changed one since the load, and says so", async () => {
    const w = await stepWorld([BAKERY]);
    const first = addScan(w, "Page 1", {}, TWO_PAGES);
    const page = addScan(w, "Page 2", { amount: "€3.00" }, { partOf: { fileId: first, place: 2 } });
    const write = w.sheets.writeCells.bind(w.sheets);
    w.sheets.writeCells = async (...args) => {
      await write(...args);
      const file = w.drive.files.find((f) => f.id === page)!;
      file.properties = { ...file.properties, "scan.personalCard": "1111" };
    };
    const stepped = await runConfirmed(w);
    expect([isInInbox(w, first), isInInbox(w, page), w.drive.moves]).toEqual([true, true, []]);
    expect(stepped.result.problems).toHaveLength(2);
    expect(linesSaid(stepped)).toEqual([
      "0 receipts filed",
      "1 receipt on a bank line, but still in the inbox: The next run moves it out",
    ]);
  });
});

describe("nothing reaches it yet", () => {
  const STEP = "src/tools/receipts-inbox/file-step.ts";
  const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
  const naming = (names: RegExp) => files.filter((f) => names.test(readFileSync(join(REPO_ROOT, f), "utf8")));

  it("no file in src/ or scripts/ imports or names it, so no route, run kind, tool or entry point can", () => {
    expect(files).toContain(STEP);
    const importers = [...fileEdges("src").edges, ...fileEdges("scripts").edges].filter((e) => e.to === STEP);
    expect(importers.map((e) => e.from)).toEqual([]);
    expect(naming(/file-step|\bfileStep\b/)).toEqual([STEP]);
  });

  it("only it and the admin's own filings give `runFile` its new options, so the command line files as it did", () => {
    // Only the admin's click reaches this one: receipts-inbox-by-hand.test.ts.
    const BY_HAND = "src/tools/receipts-inbox/by-hand.ts";
    for (const option of [/\bmergedProperties\b/, /\bmovedProperties\b/])
      expect(naming(option)).toEqual([BY_HAND, STEP, "src/tools/receipts-inbox/run.ts"]);
    expect(naming(/\bnotes: new Map\(/)).toEqual([BY_HAND]);
    expect(naming(/\bvendorMustAgree\b/)).toEqual([
      STEP,
      "src/tools/receipts-inbox/match.ts",
      "src/tools/receipts-inbox/run.ts",
    ]);
    expect(naming(/\bonly: new Set\(/)).toEqual([BY_HAND, STEP]);
    // The fake store hands its own on, as a load does, and the run that brings in receipts joins those of several years for
    // the reading step; neither gives them to `runFile`.
    expect(naming(/\bnamed: new Map\(/).sort()).toEqual([
      "src/sandbox/fakes/scan-store.ts",
      "src/tools/receipts-inbox/bring-in.ts",
      STEP,
    ]); // In the tool's own folder by any way of giving it, and elsewhere by its value: the word is used of other things there.
    expect(naming(/\brecover\b/).filter((f) => f.startsWith("src/tools/receipts-inbox/"))).toEqual([
      BY_HAND,
      STEP,
      "src/tools/receipts-inbox/run.ts",
    ]);
    expect(naming(/\brecover: /)).toEqual([BY_HAND, STEP]);
  });
});
