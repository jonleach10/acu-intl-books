// Reading the receipts as a step of a run, on the fakes: what each receipt becomes, that nothing is filed or stored in
// Google, and that a receipt has one item when the step that files receipts runs after it. The items go on the tab through
// the store and the write path, as a run will put them. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bankCsv, type CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { FakeMacText } from "../src/sandbox/fakes/mac-text";
import { memoryScanDisk } from "../src/sandbox/fakes/scan-disk";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { bankStatementsPath, monthFolderPath, resolveDriveTarget } from "../src/shared/config";
import { parseDate } from "../src/shared/dates";
import { KINDS } from "../src/shared/items/kinds";
import { ITEM_COLUMNS, ITEMS_TAB, type ItemLine, stateOf, type StoredLine } from "../src/shared/items/line";
import type { NamedLines } from "../src/shared/items/named-lines";
import { ItemReader } from "../src/shared/items/store";
import type { Program } from "../src/shared/program";
import type { MacTextProblem, MacTextResult } from "../src/shared/reading/mac-text";
import { type RunEvent, type RunResult, startSteps } from "../src/shared/run-steps";
import { withLog } from "../src/shared/write-path/run";
import { KeptExports } from "../src/tools/import-bank-statement/kept-exports";
import { LEDGER_HEADER } from "../src/tools/import-bank-statement/ledger";
import { KnownReceipts, openReceipts } from "../src/tools/receipts-inbox/known-receipts";
import type { RawReading } from "../src/tools/receipts-inbox/manifest";
import { itemOf, type ReadingItemPlan } from "../src/tools/receipts-inbox/reading-items";
import { readingStep, type ReadingStepResult } from "../src/tools/receipts-inbox/reading-step";
import type { ScanDecisions } from "../src/tools/receipts-inbox/scans";
import { readSheetLines } from "../src/tools/receipts-inbox/sheet-lines";
import { storeReadingItems } from "../src/tools/receipts-inbox/store-items";
import { lineMark } from "../src/tools/receipts-inbox/stored-scan";
import { filledCell } from "./amazon-receipts-fakes";
import { ACCOUNT, booking } from "./helpers/bank-import";
import {
  addScan,
  bankLine,
  chips,
  DriveScans,
  inboxOf,
  isInInbox,
  type Line,
  OCTOBER,
  RECEIPT,
  runStep,
  type StepWorld,
  stepWorld,
} from "./helpers/file-step-world";
import { DEMO_PROGRAM, demoContext } from "./helpers/log-rows";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const PROGRAM: Program = { ...DEMO_PROGRAM, personalCards: ["0007"], bankStatementsFolder: "Bank statements" };
const LOCAL = "/sandbox/local/receipts-inbox";
const kind = (name: string): number => [...KINDS.values()].find((k) => k.name === name)!.number;
const NO_ROW = kind("Receipt With No Row");
const UNSURE = kind("Unsure Match");
const COULDNT_READ = kind("Couldn't Read");
const PERSONAL = kind("Personal Card?");

const LINES: Line[] = [
  ["06.10.2026", "Example Bakery", "€13.40"],
  ["07.10.2026", "Example Books", "€20.00"],
  ["08.10.2026", "Example Trams", "€3.00"],
  ["08.10.2026", "Example Trams", "€3.00"],
  ["09.10.2026", "Example Garage", "€30.00"],
];
const receipt = (vendor: string, day: string, total: string, paid = "Kartenzahlung"): string =>
  [vendor, day, `Summe ${total} EUR`, paid].join("\n");
const BAKERY = receipt("Example Bakery", "05.10.2026", "13,40");
const BOOKS = receipt("Example Books", "06.10.2026", "20,00");
const GARAGE = receipt("Example Garage", "08.10.2026", "30,00");
const FLORIST = receipt("Example Florist", "12.11.2026", "47,11");
const FLORIST_LINE: Line = ["13.11.2026", "Example Florist", "€47.11"];

interface World extends StepWorld {
  /** What the Mac's reader finds in each file, by its path. */
  says: Record<string, MacTextResult>;
}

async function world(lines: Line[] = LINES): Promise<World> {
  const w = await stepWorld(lines);
  await w.ports.sheet(w.tool.id).addTab(ITEMS_TAB, [headerRow([...ITEM_COLUMNS])]);
  return Object.assign(w, { program: PROGRAM, says: {} });
}

/** A picture in the inbox that nobody has read yet; its file ID. */
function picture(
  w: World,
  name: string,
  says: string | MacTextResult,
  decisions: ScanDecisions = {},
  content = name,
): string {
  const { id } = w.drive.putFile(inboxOf(w), `${name}.pdf`, Buffer.from(content));
  w.stored.set(id, { read: null, decisions });
  w.says[`${LOCAL}/${id}.pdf`] = typeof says === "string" ? { ok: true, pages: [says] } : says;
  return id;
}

/** A scan with a reading made before; its file ID. */
const readBefore = (w: World, name: string, read: Partial<RawReading> = {}): string => addScan(w, name, read);

const itemsOf = (w: World): Promise<ItemLine[]> => new ItemReader(w.ports.sheet(w.tool.id)).read();
const openItems = async (w: World): Promise<StoredLine[]> =>
  (await itemsOf(w)).filter((l): l is StoredLine => l.known && stateOf(l) === "open");
const fileOf = ({ key: { subject } }: Pick<StoredLine, "key">): string =>
  subject.type === "file" ? subject.fileId : "";
/** In the order that `told` gives them. */
const byFile = (...items: unknown[][]) => items.sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
/** Each open item: its scan, its kind, filing's word and the bank lines it names. */
const told = (items: readonly StoredLine[]) =>
  byFile(
    ...items.map((l) => {
      const { why, as, lines } = (l.holds.state === "read" ? l.holds.data : {}) as Partial<NamedLines>;
      return [fileOf(l), l.key.kind, why, as, ...(lines ?? []).map((s) => `${s.date} ${s.cents} #${s.place}`)];
    }),
  );

interface Read {
  result: ReadingStepResult;
  outcome: RunResult;
  events: RunEvent[];
  reader: FakeMacText;
  said: string[];
}

interface Over {
  shouldStop?: (reader: FakeMacText) => boolean;
  lockLost?: (reader: FakeMacText) => boolean;
  /** Why the Mac's reader reads nothing. */
  fails?: MacTextProblem;
  bank?: KeptExports;
  sheets?: Parameters<typeof readingStep>[0]["sheets"];
  importRecord?: Parameters<typeof readingStep>[0]["importRecord"];
  scans?: DriveScans;
  /** The run has the file step after it. */
  fileStepFollows?: true;
}

const TARGET = resolveDriveTarget(PROGRAM, {});
const keptExports = (w: World): KeptExports => new KeptExports(w.drive, { program: w.program, target: TARGET });
/** An export of the bank's, kept in Drive as the import does. */
function keepExport({ drive }: World, bookings: CsvBooking[]): void {
  const folder = drive.addPath(bankStatementsPath(PROGRAM, TARGET, 2026, "Bank statements"));
  drive.putFile(folder, "export.csv", new TextEncoder().encode(bankCsv(ACCOUNT, bookings)), "text/csv");
}

/** What a step that found nothing to do gives. */
const NOTHING = { raise: [], replaces: [], settle: [] };

/** The step alone, on this Mac's disk. Its caller stores nothing. */
async function read(w: World, over: Over = {}): Promise<Read> {
  const done = await run(w, over);
  if (done.given.length !== 1) throw new Error(`The step gave ${done.given.length} results: ${done.outcome.message}`);
  return { ...done, result: done.given[0]! };
}

async function run(w: World, over: Over): Promise<Omit<Read, "result"> & { given: ReadingStepResult[] }> {
  const reader = new FakeMacText(w.says);
  const { fails } = over;
  if (fails) reader.read = async () => ({ ok: false, why: fails });
  const given: ReadingStepResult[] = [];
  const events: RunEvent[] = [];
  const step = readingStep(
    {
      scans: over.scans ?? new DriveScans(w),
      mac: reader,
      disk: memoryScanDisk(w.ports.disk),
      sheets: over.sheets ?? [w.sheets],
      bank: over.bank ?? keptExports(w),
      ...(over.importRecord ? { importRecord: over.importRecord } : {}),
      ...(over.shouldStop ? { shouldStop: () => over.shouldStop!(reader) } : {}),
      ...(over.lockLost ? { lockLost: () => over.lockLost!(reader) } : {}),
    },
    {
      program: w.program,
      rules: [],
      arrived: new Map(),
      stored: await itemsOf(w),
      today: parseDate("14.11.2026"),
      ...(over.fileStepFollows ? { fileStepFollows: true } : {}),
    },
    async (result) => void given.push(result),
  );
  const lock = { step: async () => "held" as const };
  const outcome = await startSteps([step], { lock, emit: (e) => events.push(e) }).done;
  const said = events.flatMap((e) => (e.type === "line" ? [e.text] : []));
  return { given, outcome, events, reader, said };
}

let stores = 0;
/** Puts a plan on the tab, as the run that has the step will. */
async function store(w: World, plan: ReadingItemPlan): Promise<void> {
  const runId = `20261114-1600${String(stores % 60).padStart(2, "0")}-b1c2d${(stores % 10).toString()}`;
  stores++;
  const logged = withLog(w.ports, demoContext(w.tool, { run: runId, via: "app" }));
  await storeReadingItems({ logged, lockLost: () => false }, { tool: w.tool, runId }, plan);
}

/** Puts a label on the first item of the tab, as the admin does. */
function labelFirst(w: World, text: string): void {
  const label = ITEM_COLUMNS.indexOf("Label");
  const { grid } = w.ports.sheet(w.tool.id).tab(ITEMS_TAB);
  grid[1]![label] = { ...grid[1]![label]!, text };
}

/** This Mac has read nothing yet, as the other one hasn't. */
function forgetTexts({ ports: { disk } }: World): void {
  for (const path of [...disk.files.keys()]) if (path.endsWith(".text.json")) disk.files.delete(path);
}

/** The step in a live run: what it plans goes on the tab. */
async function readAndStore(w: World, over: Over = {}): Promise<Read> {
  const done = await read(w, over);
  await store(w, done.result);
  return done;
}

/** Everything Google has of this program: files, sheets and log. */
const google = (w: World): string =>
  JSON.stringify([
    w.drive.files,
    w.drive.folders,
    w.ports.spreadsheets.ids().map((id) => [id, w.ports.sheet(id).tabs.map((t) => [t.title, t.grid])]),
  ]);

/** The file step after it, given what the reading step told; its items go on the tab too. */
async function fileAndStore(w: World, unread: readonly string[]) {
  const stepped = await runStep(w, {
    unread,
    open: (await openItems(w)).map((l) => ({ kind: l.key.kind, fileId: fileOf(l) })),
  });
  const { raise, settle } = stepped.result;
  const lines = await openItems(w);
  await store(w, {
    raise: raise.map((item) => ({ ...itemOf(item, "Receipts inbox"), label: "" })),
    replaces: [],
    settle: settle.map(({ kind: k, fileId, how }) => ({
      line: lines.find((l) => l.key.kind === k && fileOf(l) === fileId)!,
      how,
    })),
  });
  return stepped;
}

describe("what each open receipt becomes", () => {
  it("is one item, of the kinds and in the words the list has", async () => {
    const w = await world();
    const suggested = picture(w, "Suggested", BAKERY);
    const either = picture(w, "Either", receipt("Example Trams", "07.10.2026", "3,00"));
    const waits = picture(w, "Waits", FLORIST);
    const cash = picture(w, "Cash", receipt("Example Market", "05.10.2026", "5,00", "Bar bezahlt"));
    const own = picture(w, "Own card", receipt("Example Garage", "08.10.2026", "30,00", "Karte **** 0007"));
    const locked = picture(w, "Locked", { ok: false, why: "locked" });
    const [one, two] = [picture(w, "One", BOOKS), picture(w, "Two", `${BOOKS}\n`)];
    const { result, outcome, said } = await readAndStore(w);
    expect(told(await openItems(w))).toEqual(
      [
        [suggested, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"],
        [either, UNSURE, "ambiguous", "choice", "08.10.2026 300 #1", "08.10.2026 300 #2"],
        [waits, NO_ROW, "waiting", "choice"],
        [cash, NO_ROW, "cash", "choice"],
        [own, PERSONAL, undefined, undefined],
        [locked, COULDNT_READ, undefined, undefined],
        [one, UNSURE, "clash", "choice", "07.10.2026 2000 #1"],
        [two, UNSURE, "clash", "choice", "07.10.2026 2000 #1"],
      ].sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    );
    const items = await openItems(w);
    const item = (id: string) => items.find((l) => fileOf(l) === id)!;
    expect([item(suggested).what, item(suggested).month]).toEqual([
      "Example Bakery, 05.10.2026, €13.40",
      { year: 2026, month: 10 },
    ]);
    expect([item(waits).what, item(waits).waitFrom]).toEqual(["Scan", parseDate("14.11.2026")]);
    expect(item(locked).holds).toMatchObject({
      data: { message: "This receipt needs a password. Save a copy without one." },
    });
    expect(result.told.sort()).toEqual([suggested, either, waits, cash, own, locked, one, two].sort());
    expect(said).toEqual(["7 receipts read", "1 with a bank line", "6 to look at", "1 receipt couldn't be read"]);
    expect(outcome.counts).toEqual({ read: 7, withLine: 1, toLookAt: 6, couldntRead: 1 });
  });

  it("is a possible copy when its line has a receipt already, also when several as good all have", async () => {
    const w = await world();
    const scan = picture(w, "Either", receipt("Example Trams", "07.10.2026", "3,00"));
    const { grid } = w.sheets.tab(OCTOBER);
    for (const row of [3, 4]) grid[row]![5] = { ...grid[row]![5]!, text: "Filed.pdf" };
    await readAndStore(w);
    expect(told(await openItems(w))).toEqual([
      [scan, NO_ROW, "copy?", "copy", "08.10.2026 300 #1", "08.10.2026 300 #2"],
    ]);
    grid[4]![5] = { ...grid[4]![5]!, text: "" };
    await readAndStore(w);
    expect(told(await openItems(w))).toEqual([[scan, UNSURE, "ambiguous", "choice", "08.10.2026 300 #2"]]);
  });

  it("goes by a reading that is there already, and by its vendor's own name", async () => {
    const w = await world([...LINES, ["10.10.2026", "Example Foto/Video", "€44.00"]]);
    const before = readBefore(w, "Before", { vendor: "Example Books", amount: "€20.00", date: "06.10.2026" });
    const slash = picture(w, "Slash", receipt("Example Foto/Video", "09.10.2026", "44,00"));
    const { reader } = await readAndStore(w);
    expect(reader.asked).toEqual([`${LOCAL}/${slash}.pdf`]);
    expect((await openItems(w)).map((l) => [fileOf(l), l.what]).sort()).toEqual(
      [
        [before, "Example Books, 06.10.2026, €20.00"],
        [slash, "Example Foto/Video, 09.10.2026, €44.00"],
      ].sort(),
    );
  });

  it("is looked for in every open finance sheet", async () => {
    const w = await world();
    const [bakery, florist] = [
      picture(w, "Bakery", BAKERY),
      picture(w, "Florist", receipt("Example Florist", "02.01.2027", "47,11")),
    ];
    const other = w.ports.sheet("next-years-sheet");
    await other.addMonth("(1) January 2027", [bankLine(["04.01.2027", "Example Florist", "€47.11"])]);
    const tabOf = async (sheets: Over["sheets"]) =>
      new Map((await read(w, { sheets })).result.raise.map((i) => [fileOf(i), (i.holds as NamedLines).lines[0]?.tab]));
    expect(await tabOf([w.sheets])).toEqual(
      new Map([
        [bakery, OCTOBER],
        [florist, undefined],
      ]),
    );
    expect((await tabOf([w.sheets, other])).get(florist)).toBe("(1) January 2027");
  });
});

describe("a run after another", () => {
  it("changes nothing when nothing is new, and reads no receipt again", async () => {
    const w = await world();
    for (const [name, says] of Object.entries({ BAKERY, BOOKS, GARAGE, FLORIST })) picture(w, name, says);
    picture(w, "Locked", { ok: false, why: "locked" });
    const first = await readAndStore(w);
    const before = await itemsOf(w);
    const second = await readAndStore(w);
    expect(second.result).toEqual({ ...NOTHING, told: first.result.told });
    expect([first.reader.asked.length, second.reader.asked]).toEqual([5, []]);
    expect(await itemsOf(w)).toEqual(before);
    expect(second.outcome.counts).toEqual(first.outcome.counts);
  });

  it("suggests the line once it is at the bank, to a receipt that waited for it, and keeps the admin's label", async () => {
    const w = await world();
    const scan = picture(w, "Florist", FLORIST);
    await readAndStore(w);
    labelFirst(w, "Ask Someone");
    w.sheets.tab(OCTOBER).grid.push(bankLine(FLORIST_LINE));
    const { result } = await readAndStore(w);
    expect([result.replaces.map(fileOf), result.settle]).toEqual([[scan], []]);
    const open = await openItems(w);
    expect(told(open)).toEqual([[scan, UNSURE, "confirm?", "choice", "13.11.2026 4711 #1"]]);
    expect(open[0]!.label).toBe("Ask Someone");
  });

  it("doesn't offer a line the admin said the receipt isn't on, and offers another that fits", async () => {
    const w = await world();
    const [scan, other] = [picture(w, "One", BAKERY), picture(w, "Two", `${BAKERY}\n`)];
    const line = { type: "row", tab: OCTOBER, date: parseDate("06.10.2026"), cents: 1340, place: 1 } as const;
    w.stored.set(scan, { read: null, decisions: { notLines: [lineMark(line)] } as ScanDecisions });
    await readAndStore(w);
    // Nor does it want that line from the other receipt.
    const others = [other, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"];
    const both = (its: unknown[]) => [its, others].sort(([a], [b]) => (a! < b! ? -1 : 1));
    expect(told(await openItems(w))).toEqual(both([scan, NO_ROW, "waiting", "choice"]));
    w.sheets.tab(OCTOBER).grid.push(bankLine(["06.10.2026", "Example Bakery", "€13.40"]));
    await readAndStore(w);
    const its = (await openItems(w)).filter((l) => fileOf(l) === scan);
    expect(told(its)).toEqual([[scan, UNSURE, "confirm?", "choice", "06.10.2026 1340 #2"]]);
  });

  it("says so of both when a second receipt wants the line of the first, and takes it back when that one goes", async () => {
    const w = await world();
    const one = picture(w, "One", BAKERY);
    await readAndStore(w);
    labelFirst(w, "Ask Someone");
    const two = picture(w, "Two", `${BAKERY}\n`);
    const { result } = await readAndStore(w);
    expect([result.replaces.map(fileOf), result.settle]).toEqual([[one], []]);
    const clash = (id: string) => [id, UNSURE, "clash", "choice", "06.10.2026 1340 #1"];
    expect(told(await openItems(w))).toEqual([clash(one), clash(two)].sort(([a], [b]) => (a! < b! ? -1 : 1)));
    expect((await openItems(w)).find((l) => fileOf(l) === one)!.label).toBe("Ask Someone");

    w.stored.set(two, { read: null, decisions: { discarded: "Private" } });
    const { replaces, settle } = (await readAndStore(w)).result;
    expect(replaces.map(fileOf)).toEqual([one]);
    expect(settle.map((s) => [fileOf(s.line), s.how])).toEqual([[two, "Set aside by hand"]]);
    expect(told(await openItems(w))).toEqual([[one, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"]]);
  });

  it("keeps the admin's label wherever a run that replaces an item breaks off", async () => {
    let writes = 0;
    for (let isDone = false; !isDone; writes++) {
      const w = await world();
      const one = picture(w, "One", BAKERY);
      await readAndStore(w);
      labelFirst(w, "Ask Someone");
      picture(w, "Two", `${BAKERY}\n`);

      const sheet = w.ports.sheet(w.tool.id);
      const batchUpdate = sheet.batchUpdate.bind(sheet);
      let left = writes;
      sheet.batchUpdate = (requests) => (left-- > 0 ? batchUpdate(requests) : Promise.reject(new Error("Cut off")));
      isDone = await readAndStore(w).then(
        () => true,
        () => false,
      );
      sheet.batchUpdate = batchUpdate;
      expect((await openItems(w)).filter((l) => fileOf(l) === one)).toHaveLength(1);
      await readAndStore(w);
      const label = new Map((await openItems(w)).map((l) => [fileOf(l), l.label])).get(one);
      expect([writes, label]).toEqual([writes, "Ask Someone"]);
    }
    expect(writes).toBeGreaterThan(1);
  });

  it("leaves an item alone whose Holds the other Mac's newer version wrote", async () => {
    const w = await world();
    picture(w, "One", BAKERY);
    await readAndStore(w);
    const holds = ITEM_COLUMNS.indexOf("Holds");
    const tab = w.ports.sheet(w.tool.id).tab(ITEMS_TAB).grid;
    tab[1]![holds] = { ...tab[1]![holds]!, text: '{"v":99}' };
    picture(w, "Two", `${BAKERY}\n`);
    const { result } = await read(w);
    expect([result.raise.length, result.settle]).toEqual([1, []]);
  });

  it("closes the item of a scan that left the inbox, and leaves one alone that the load couldn't place", async () => {
    const w = await world();
    const [gone, newer] = [picture(w, "Gone", BAKERY), picture(w, "Newer", BOOKS)];
    await readAndStore(w);
    w.drive.files.splice(
      w.drive.files.findIndex((f) => f.id === gone),
      1,
    );
    w.stored.clear();
    w.drive.files.find((f) => f.id === newer)!.properties = { "scan.somethingNew": "yes" };
    const { result } = await readAndStore(w);
    expect(result.settle.map((s) => [fileOf(s.line), s.how])).toEqual([[gone, "No longer in the inbox"]]);
    expect((await openItems(w)).map(fileOf)).toEqual([newer]);
  });
});

describe("two equal files", () => {
  it("are one receipt with its bank line, and the other's item is closed", async () => {
    const w = await world();
    const first = picture(w, "Emailed", BAKERY);
    const second = picture(w, "Scanned", BAKERY);
    await readAndStore(w);
    expect(told(await openItems(w)).map(([id, , why]) => [id, why])).toEqual(
      byFile([first, "clash"], [second, "clash"]),
    );
    // Now they are equal, as another version of the file makes them.
    const [one, two] = [first, second].map((id) => w.drive.files.find((f) => f.id === id)!);
    two!.md5Checksum = one!.md5Checksum;
    const { result, said, outcome } = await readAndStore(w);
    const [shown, copy] = [first, second].sort();
    expect(told(await openItems(w))).toEqual([[shown, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"]]);
    expect(result.settle.map((s) => [fileOf(s.line), s.how])).toEqual([[copy, "The same file as another receipt"]]);
    expect(result.told).toEqual([shown]);
    expect(said).toContain("1 receipt left out: The same file as another receipt");
    expect(outcome.counts).toMatchObject({ read: 1, withLine: 1, sameFile: 1 });
  });

  it("are the one that came in first, also when both came in on one day", async () => {
    const w = await world();
    const ids = [picture(w, "One", BAKERY, {}, "x"), picture(w, "Two", BAKERY, {}, "x")].sort();
    const at = (id: string, time: string): void => {
      w.drive.files.find((f) => f.id === id)!.createdTime = time;
    };
    at(ids[1]!, "2026-11-13T09:00:00.000Z");
    at(ids[0]!, "2026-11-13T17:00:00.000Z");
    expect((await read(w)).result.told).toEqual([ids[1]]);
  });

  it("are none once one of them is on a bank line, and one again when it is taken off", async () => {
    const w = await world();
    const [filed, equal] = [picture(w, "Filed", BAKERY, {}, "x"), picture(w, "Equal", BAKERY, {}, "x")];
    const other = picture(w, "Other", BOOKS);
    const file = w.drive.files.find((f) => f.id === filed)!;
    const inbox = file.folderId;
    file.folderId = w.drive.addPath(monthFolderPath(PROGRAM, TARGET, 2026, 10));
    const { grid } = w.sheets.tab(OCTOBER);
    const empty = grid[1]![RECEIPT]!;
    grid[1]![RECEIPT] = filledCell(filed);
    const run = await readAndStore(w);
    expect([run.result.told, run.outcome.counts?.["sameFile"]]).toEqual([[other], 1]);

    file.folderId = inbox;
    grid[1]![RECEIPT] = empty;
    const { told: again } = (await read(w)).result;
    expect(again.sort()).toEqual([[filed, equal].sort()[0]!, other].sort());
  });
});

describe("a run that couldn't look", () => {
  const POWER = "Beispielwerke\nRechnung BW-70815\n25.09.2026\nSumme 84,00 EUR";
  const POWER_LINE: Line = ["20.10.2026", "Example Power", "€84.00"];
  const keepPower = (w: World) =>
    keepExport(w, [{ ...booking("20.10.2026", "BEISPIELWERKE GMBH", -8400), purpose: "Rechnung BW-70815" }]);

  it("leaves a suggested line when Drive doesn't list or give the bank's exports", async () => {
    const w = await world([POWER_LINE]);
    const scan = picture(w, "Bill", POWER);
    keepPower(w);
    await readAndStore(w);
    const suggested = [[scan, UNSURE, "confirm?", "choice", "20.10.2026 8400 #1"]];
    expect(told(await openItems(w))).toEqual(suggested);
    const before = await itemsOf(w);
    for (const call of ["listFiles", "readBytes"] as const) {
      const drive = new Proxy(w.drive, {
        get: (real, name) => (name === call ? () => Promise.reject(new Error("503")) : Reflect.get(real, name)),
      });
      await readAndStore(w, { bank: new KeptExports(drive, { program: PROGRAM, target: TARGET }) });
      expect(await itemsOf(w)).toEqual(before);
    }
    await readAndStore(w);
    expect(await itemsOf(w)).toEqual(before);
  });

  it.each(["timed-out", "failed", "not-a-mac"] as const)(
    "leaves a suggested line when the Mac's reader says %s, and tells of a receipt that has no item",
    async (why) => {
      const w = await world();
      const scan = picture(w, "Bakery", BAKERY);
      await readAndStore(w);
      const other = picture(w, "Books", BOOKS);
      forgetTexts(w);
      await readAndStore(w, { fails: why });
      expect(told(await openItems(w))).toEqual(
        byFile([scan, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"], [other, COULDNT_READ, undefined, undefined]),
      );
    },
  );

  it("changes the item once a receipt is known to be unreadable for good", async () => {
    const w = await world();
    const scan = picture(w, "Bakery", BAKERY);
    await readAndStore(w);
    forgetTexts(w);
    await readAndStore(w, { fails: "locked" });
    expect(told(await openItems(w))).toEqual([[scan, COULDNT_READ, undefined, undefined]]);
  });
});

describe("a lost lock", () => {
  it("ends the reading, and nothing is told, since another run may be writing", async () => {
    const w = await world();
    for (const [name, says] of Object.entries({ BAKERY, BOOKS, GARAGE })) picture(w, name, says);
    const lost = await run(w, { lockLost: (reader) => reader.asked.length === 1 });
    expect([lost.reader.asked.length, lost.given]).toEqual([1, []]);
    // Lost with every receipt read already, too.
    await readAndStore(w);
    expect((await run(w, { lockLost: () => true })).given).toEqual([]);
  });
});

describe("a Stop", () => {
  it("after the second of four keeps two, with their items, and the next run reads the other two", async () => {
    const w = await world();
    const scans = Object.entries({ BAKERY, BOOKS, GARAGE, FLORIST }).map(([name, says]) => picture(w, name, says));
    const stopped = await readAndStore(w, { shouldStop: (reader) => reader.asked.length === 2 });
    expect(stopped.reader.asked).toHaveLength(2);
    expect(stopped.said).toEqual(["2 receipts read", "2 with a bank line", "2 receipts left for the next run"]);
    const kept = (await openItems(w)).map(fileOf);
    expect(kept).toHaveLength(2);
    const next = await readAndStore(w);
    expect(next.reader.asked.map((path) => /([^/]+)\.pdf$/.exec(path)![1]).sort()).toEqual(
      scans.filter((id) => !kept.includes(id)).sort(),
    );
    expect((await openItems(w)).map(fileOf).sort()).toEqual([...scans].sort());
    expect(next.result.settle).toEqual([]);
  });

  it("leaves the item of a receipt it didn't get to as it was", async () => {
    const w = await world();
    const scan = picture(w, "Florist", FLORIST);
    await readAndStore(w);
    forgetTexts(w);
    w.sheets.tab(OCTOBER).grid.push(bankLine(FLORIST_LINE));
    const { result } = await readAndStore(w, { shouldStop: () => true });
    expect(result).toEqual({ ...NOTHING, told: [] });
    expect(told(await openItems(w))).toEqual([[scan, NO_ROW, "waiting", "choice"]]);
  });

  it("gets to all of them in runs that are each stopped after one, though the Mac fails at each and tries it again", async () => {
    const w = await world();
    const scans = ["A", "B", "C"].map((name) => picture(w, name, { ok: false, why: "timed-out" }));
    for (let run = 1; run <= scans.length; run++) {
      await readAndStore(w, { shouldStop: (reader) => reader.asked.length === 1 });
      expect(await openItems(w)).toHaveLength(run);
    }
    expect((await openItems(w)).map(fileOf).sort()).toEqual([...scans].sort());
  });

  it("keeps the item of a receipt whose equal, an older file it didn't get to, is to take its place", async () => {
    const w = await world();
    const listed = picture(w, "Listed", BAKERY, {}, "x");
    await readAndStore(w);
    // The next run is the other Mac's, which has read neither.
    forgetTexts(w);
    const older = picture(w, "Older", BAKERY, {}, "x");
    w.drive.files.find((f) => f.id === older)!.createdTime = "2026-01-02T09:00:00.000Z";
    await readAndStore(w, { shouldStop: () => true });
    expect((await openItems(w)).map(fileOf)).toEqual([listed]);
    await readAndStore(w);
    expect((await openItems(w)).map(fileOf)).toEqual([older]);
  });
});

describe("how far it is", () => {
  const progress = ({ events }: Read): string[] =>
    events.flatMap((e) => (e.type === "progress" ? [`${e.piece} ${e.n} of ${e.of}`] : []));

  it("counts the receipts that have to be read now, and none this Mac has read before", async () => {
    const w = await world();
    picture(w, "A", BAKERY);
    readBefore(w, "Typed");
    expect(progress(await readAndStore(w))).toEqual(["receipt 1 of 1"]);
    picture(w, "B", BOOKS);
    picture(w, "C", { ok: false, why: "no-text" });
    expect(progress(await readAndStore(w))).toEqual(["receipt 1 of 2", "receipt 2 of 2"]);
    expect(progress(await readAndStore(w))).toEqual([]);
  });

  it("tells each receipt before it is begun, and none that a Stop left", async () => {
    const w = await world();
    for (const [name, says] of Object.entries({ BAKERY, BOOKS, GARAGE })) picture(w, name, says);
    const stopped = await readAndStore(w, { shouldStop: (reader) => reader.asked.length === 2 });
    expect(progress(stopped)).toEqual(["receipt 1 of 3", "receipt 2 of 3"]);
  });
});

describe("a receipt that can't be read", () => {
  it.each([
    ["locked", "This receipt needs a password. Save a copy without one."],
    ["broken", "This receipt can't be opened. The file is damaged, or isn't a PDF or a picture."],
    ["no-text", "No text was found on this receipt."],
    ["timed-out", "Reading this receipt took too long, so it was stopped."],
  ] as const)("says why, when it is %s, and doesn't stop the others", async (why, message) => {
    const w = await world();
    const scan = picture(w, "A", { ok: false, why });
    const other = picture(w, "B", BAKERY);
    await readAndStore(w);
    const items = await openItems(w);
    expect(items.map(fileOf).sort()).toEqual([scan, other].sort());
    expect(items.find((l) => fileOf(l) === scan)!.holds).toEqual({ state: "read", data: { message } });
  });

  it("says so of each on a machine that isn't a Mac, and is read once there is one", async () => {
    const w = await world();
    const scans = [picture(w, "A", BAKERY), picture(w, "B", BOOKS)];
    await readAndStore(w, { fails: "not-a-mac" });
    const items = await openItems(w);
    expect(items.map((l) => [l.key.kind, l.holds.state === "read" && l.holds.data])).toEqual(
      scans.map(() => [COULDNT_READ, { message: "The text on a scan can only be read on a Mac." }]),
    );
    await readAndStore(w);
    expect((await openItems(w)).map((l) => l.key.kind)).toEqual([UNSURE, UNSURE]);
  });

  it("says so when Drive doesn't give its PDF, once however many runs try, and the others are read", async () => {
    const w = await world();
    const [bad, good] = [picture(w, "Bad", BAKERY), picture(w, "Good", BOOKS)];
    class Down extends DriveScans {
      override localFile(entry: Parameters<DriveScans["localFile"]>[0]): Promise<string> {
        return entry.fileId === bad ? Promise.reject(new Error("Bad.pdf is down")) : super.localFile(entry);
      }
    }
    const { said, result } = await readAndStore(w, { scans: new Down(w) });
    expect(said).toEqual([
      "1 receipt read",
      "1 with a bank line",
      "1 receipt not fetched from Drive: The next run tries again",
    ]);
    expect(result.told.sort()).toEqual([bad, good].sort());
    const suggested = [good, UNSURE, "confirm?", "choice", "07.10.2026 2000 #1"];
    for (let run = 0; run < 3; run++) {
      const items = await openItems(w);
      expect(told(items)).toEqual(byFile([bad, COULDNT_READ, undefined, undefined], suggested));
      expect(items.find((l) => fileOf(l) === bad)!.holds).toMatchObject({
        data: { message: "This receipt couldn't be fetched from Google Drive. The next run tries again." },
      });
      expect((await readAndStore(w, { scans: new Down(w) })).result).toMatchObject(NOTHING);
    }
    await readAndStore(w);
    expect(told(await openItems(w))).toEqual(
      byFile([bad, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"], suggested),
    );
  });

  it("is counted when it is a photo, which no scan's item can speak of", async () => {
    const w = await world();
    w.drive.putFile(inboxOf(w), "Photo.jpg", Buffer.from("a photo"), "image/jpeg");
    const { said, result } = await read(w);
    expect(said).toEqual(["0 receipts read", "1 file in the inbox left out: Only a PDF can be read"]);
    expect(result).toEqual({ ...NOTHING, told: [] });
  });

  it("isn't called a copy of itself when the PDF made of its pages is on a line already: its item stays", async () => {
    const w = await world();
    const first = picture(w, "Page 1", "Example Bakery\n05.10.2026", { pages: 2 });
    picture(w, "Page 2", "Summe 13,40 EUR\nKartenzahlung", { partOf: { fileId: first, place: 2 } });
    await readAndStore(w);
    const before = await openItems(w);
    expect(told(before)).toEqual([[first, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"]]);
    // A filing that stopped before it moved the pages.
    const october = w.drive.addPath(monthFolderPath(PROGRAM, TARGET, 2026, 10));
    const both = w.drive.putFile(october, "Both.pdf", Buffer.from("both"));
    both.appProperties = { mergedFrom: first };
    w.sheets.tab(OCTOBER).grid[1]![RECEIPT] = filledCell(both.id);
    const isLeft = async () => {
      const { said, result } = await readAndStore(w);
      expect(said).toEqual([
        "0 receipts read",
        "1 receipt left out: Already on a bank line, though still in the inbox",
      ]);
      expect(result).toEqual({ ...NOTHING, told: [] });
      expect(await openItems(w)).toEqual(before);
    };
    await isLeft();
    // Nor is it done with once the first page is out and the second isn't.
    const page = w.drive.files.find((f) => f.id === first)!;
    page.appProperties = { mergedInto: both.id };
    Object.assign(page, { folderId: october, parents: [october] });
    await isLeft();
  });

  it("isn't read while a page of it is missing, and says so", async () => {
    const w = await world();
    const scan = picture(w, "First of two", BAKERY, { pages: 2 });
    const { said, reader, result } = await readAndStore(w);
    expect(said).toEqual(["0 receipts read", "1 receipt left out: A page is missing"]);
    expect([reader.asked, result.told]).toEqual([[], [scan]]);
    const [item, ...others] = await openItems(w);
    expect([fileOf(item!), item!.key.kind, item!.holds, others]).toEqual([
      scan,
      COULDNT_READ,
      {
        state: "read",
        data: {
          message: "A page of this receipt is missing. Put it in the receipts inbox, or this receipt can't be filed.",
        },
      },
      [],
    ]);
    expect((await readAndStore(w)).result).toMatchObject(NOTHING);
  });
});

describe("with the step that files receipts after it", () => {
  const FOLLOWS: Over = { fileStepFollows: true };

  it("files nothing by itself, and neither step stores a reading", async () => {
    const w = await world();
    const scans = Object.entries({ BAKERY, BOOKS, GARAGE }).map(([name, says]) => picture(w, name, says));
    const { result } = await read(w, FOLLOWS);
    const { outcome, result: filed } = await runStep(w, { unread: result.told });
    expect([chips(w), w.drive.moves, w.drive.uploads, outcome.counts]).toEqual([[], [], [], { filed: 0 }]);
    expect([filed.raise, scans.every((id) => isInInbox(w, id))]).toEqual([[], true]);
    expect(JSON.stringify(w.drive.files.map((f) => f.properties))).not.toContain("reading.is");
  });

  it("gives a receipt one item, run after run", async () => {
    const w = await world([...LINES, FLORIST_LINE]);
    const unread = picture(w, "Unread", BAKERY);
    const before = readBefore(w, "Before", { vendor: "Example Books", amount: "€20.00", date: "06.10.2026" });
    // An invoice from weeks before: the file step's rule offers its line, and its text alone doesn't make one sure.
    const invoice = readBefore(w, "Invoice", {
      vendor: "Example Garage",
      amount: "€30.00",
      date: "15.09.2026",
      kind: "invoice",
      paidBy: "transfer",
    });
    const cash = readBefore(w, "Cash", { paidBy: "cash", amount: "€5.00" });
    const named = readBefore(w, "Named", { vendor: "Example Florist", amount: "€47.11", date: "12.11.2026" });
    w.confirmed.set(named, { type: "row", tab: OCTOBER, date: parseDate("13.11.2026"), cents: 4711, place: 1 });
    const lineGone = readBefore(w, "Line gone", { vendor: "Example Trams", amount: "€3.00", date: "07.10.2026" });
    w.confirmed.set(lineGone, { type: "row", tab: OCTOBER, date: parseDate("08.10.2026"), cents: 300, place: 3 });

    for (let run = 0; run < 2; run++) {
      const { result } = await readAndStore(w, FOLLOWS);
      expect(result.told.sort()).toEqual([unread, before, invoice, cash].sort());
      const filed = await fileAndStore(w, result.told);
      if (run === 1) {
        expect(result).toMatchObject({ raise: [], settle: [] });
        expect(filed.result).toMatchObject({ raise: [], settle: [] });
      }
      expect(told(await openItems(w))).toEqual(
        [
          [unread, UNSURE, "confirm?", "choice", "06.10.2026 1340 #1"],
          [before, UNSURE, "confirm?", "choice", "07.10.2026 2000 #1"],
          [invoice, NO_ROW, "waiting", "choice"],
          [cash, NO_ROW, "cash", "choice"],
          [lineGone, UNSURE, "line-gone", "choice", "08.10.2026 300 #1", "08.10.2026 300 #2"],
        ].sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
      );
      expect(chips(w).map(([, id]) => id)).toEqual([named]);
    }
    // Not told, the file step would have its own say of a receipt.
    const alone = await runStep(w);
    expect(alone.result.raise.filter((i) => i.fileId === invoice).map((i) => [i.kind, i.reason])).toEqual([
      [UNSURE, "confirm?"],
    ]);
  });

  it("says what a receipt with a named line is while a page of it isn't read, since the file step can't", async () => {
    const w = await world();
    const scan = picture(w, "Named", BAKERY);
    w.confirmed.set(scan, { type: "row", tab: OCTOBER, date: parseDate("06.10.2026"), cents: 1340, place: 1 });
    const { result } = await readAndStore(w, FOLLOWS);
    await fileAndStore(w, result.told);
    expect((await openItems(w)).map(fileOf)).toEqual([scan]);
  });

  it("doesn't suggest a line that the admin named for a receipt that isn't filed yet", async () => {
    const w = await world();
    const named = readBefore(w, "Named", { vendor: "Example Market", amount: "€15.00", date: "05.10.2026" });
    w.confirmed.set(named, { type: "row", tab: OCTOBER, date: parseDate("06.10.2026"), cents: 1340, place: 1 });
    const other = picture(w, "Other", BAKERY);
    const { result } = await readAndStore(w, FOLLOWS);
    expect(result.told).toEqual([other]);
    expect(told(await openItems(w))).toEqual([[other, UNSURE, "clash", "choice", "06.10.2026 1340 #1"]]);
  });

  it("the reading a click stores is taken by both, also of a vendor with / in its name", async () => {
    const w = await world([["10.10.2026", "Example Foto/Video_Shop", "€44.00"]]);
    const scan = picture(w, "Slash", receipt("Example Foto/Video_Shop", "09.10.2026", "44,00"));
    const scans = new DriveScans(w);
    const mac = new FakeMacText(w.says);
    const known = new KnownReceipts({ scans, mac, disk: memoryScanDisk(w.ports.disk), bank: keptExports(w) });
    const receipts = openReceipts((await scans.load()).manifest);
    await known.read(receipts[0]!);
    const context = {
      rules: [],
      personalCards: [],
      today: parseDate("14.11.2026"),
      oldestYear: null,
      named: new Map(),
    };
    const [found] = await known.lines(receipts, await readSheetLines(w.sheets, w.program), context);
    const best = found!.lines[0]!;

    w.stored.set(scan, { read: best.reading, decisions: {} });
    w.confirmed.set(scan, best.line.subject);
    const { result } = await read(w, FOLLOWS);
    expect(result.told).toEqual([]);
    const filed = await runStep(w, { unread: result.told });
    expect([filed.result.problems, chips(w)]).toEqual([
      [],
      [[`${OCTOBER} 10.10.2026 Example Foto/Video_Shop €44.00`, scan]],
    ]);
  });
});

describe("a preview", () => {
  it("is the same step, whose caller stores nothing: it gives the run's counts, and writes nothing to Google", async () => {
    const w = await world();
    for (const [name, says] of Object.entries({ BAKERY, BOOKS, FLORIST })) picture(w, name, says);
    readBefore(w, "Before");
    await new DriveScans(w).load();
    const before = google(w);
    const preview = await read(w);
    expect(google(w)).toBe(before);
    const run = await readAndStore(w);
    expect(preview.outcome).toEqual(run.outcome);
    expect(preview.said).toEqual(run.said);
    expect(run.result).toEqual(preview.result);
  });
});

describe("what the step says", () => {
  const IBAN = "DE00 1234 5678 9012 3456 78";
  const SECRETS = [IBAN, IBAN.replaceAll(" ", ""), "Example Bakery", "13,40", "13.40", "Zimtschnecke"];

  it("has no receipt text, vendor, amount or bank identifier in a count, a line or an error", async () => {
    const w = await world();
    picture(w, "Own", `${BAKERY}\nZimtschnecke\nIBAN ${IBAN}`);
    picture(w, "Bad", { ok: false, why: "failed" });
    const { events, outcome } = await readAndStore(w);
    // From the text this Mac kept.
    const again = await readAndStore(w);
    expect(again.reader.asked).toHaveLength(1);
    events.push(...again.events);
    const failing = new FakeMacText(w.says);
    const step = readingStep(
      {
        scans: new DriveScans(w),
        mac: failing,
        disk: memoryScanDisk(w.ports.disk),
        bank: keptExports(w),
        sheets: [{ listTabs: () => Promise.reject(new Error("Google is down")), readTabs: w.sheets.readTabs }],
      },
      { program: w.program, rules: [], arrived: new Map(), stored: [], today: parseDate("14.11.2026") },
      async () => {},
    );
    const errors: unknown[] = [];
    const failed = await startSteps([step], {
      lock: { step: async () => "held" as const },
      emit: (e) => events.push(e),
      onError: (err) => errors.push(err),
    }).done;
    expect([failed.outcome, errors.length]).toEqual(["failed", 1]);
    const all = [JSON.stringify([events, outcome, failed]), String((errors[0] as Error).stack)].join();
    expect(SECRETS.filter((s) => all.includes(s))).toEqual([]);

    // Nor does Google have the text: the item has the bank line's name, day and amount, and no more.
    const stored = google(w);
    expect(["Zimtschnecke", IBAN, IBAN.replaceAll(" ", "")].filter((s) => stored.includes(s))).toEqual([]);
    // This Mac has it once, in the receipt's own copy (ADR 0002).
    const copies = [...w.ports.disk.files].filter(([, bytes]) => Buffer.from(bytes).includes("Zimtschnecke"));
    expect(copies.map(([path]) => path)).toEqual([
      expect.stringMatching(/^\/sandbox\/local\/receipts-inbox\/[0-9a-f]{32}\.text\.json$/),
    ]);
  });
});

describe("the bank's kept export", () => {
  it("gets a receipt its line, and nothing of it is told, stored or put on the disk", async () => {
    const w = await world([["20.10.2026", "Example Power", "€84.00"]]);
    const scan = picture(w, "Bill", "Beispielwerke\nRechnung BW-70815\n25.09.2026\nSumme 84,00 EUR");
    expect(told((await readAndStore(w), await openItems(w)))).toEqual([[scan, NO_ROW, "waiting", "choice"]]);

    const [account, creditor] = [ACCOUNT, "DE00ZZZ00000000001"];
    keepExport(w, [
      {
        ...booking("20.10.2026", "BEISPIELWERKE GMBH", -8400),
        bookingText: "BEISPIELWERKE GMBH End-To-End Reference:BW-70815",
        purpose: `Zählerstand ${creditor}`,
      },
    ]);
    const { events, result } = await readAndStore(w);
    expect(told(await openItems(w))).toEqual([[scan, UNSURE, "confirm?", "choice", "20.10.2026 8400 #1"]]);
    const all = JSON.stringify([
      events,
      result,
      google(w),
      [...w.ports.disk.files].map(([, b]) => Buffer.from(b).toString()),
    ]);
    expect([account, creditor, "BEISPIELWERKE", "Zählerstand"].filter((s) => all.includes(s))).toEqual([]);
  });
});

it("goes by the tool spreadsheet's import record when it is given one", async () => {
  const w = await world([
    ["06.10.2026", "Example Bakery", "€13.40"],
    ["07.10.2026", "Example Bakery", "€13.40"],
  ]);
  const scan = picture(w, "Scan", BAKERY);
  // The card was used on the receipt's day for the second line alone.
  const used = [
    ["06.10.2026", "04.10.2026 08:00:00"],
    ["07.10.2026", "05.10.2026 09:42:10"],
  ];
  const lines = used.map(([date, purchased]) =>
    ["print", date!, "", "Example Bakery", OCTOBER, "2026-11-01T09:00:00.000Z", "a.csv", purchased!].map((text, i) =>
      i === 2 ? cell("€-13.40", -13.4) : cell(text),
    ),
  );
  const importRecord = async () => [headerRow([...LEDGER_HEADER]), ...lines];
  const named = ({ result }: Read) => {
    const [item] = result.raise;
    const { why, lines: its } = item!.holds as unknown as NamedLines;
    return [(item!.key.subject as { fileId: string }).fileId, why, its.map((l) => l.date)];
  };
  expect(named(await read(w))).toEqual([scan, "ambiguous", ["06.10.2026", "07.10.2026"]]);
  expect(named(await read(w, { importRecord }))).toEqual([scan, "confirm?", ["07.10.2026"]]);
});

describe("nothing reaches it yet", () => {
  it("only the run that has it, the admin's own filings and the sandbox name it or what it is made of, and no route or tool can", () => {
    const inbox = "src/tools/receipts-inbox";
    const own = [
      "src/tools/import-bank-statement/kept-exports.ts",
      ...["bank-side", "copies", "known-receipts", "reading-items", "reading-step", "sheet-lines", "store-items"].map(
        (n) => `${inbox}/${n}.ts`,
      ),
    ];
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    for (const file of own) expect(files).toContain(file);
    const names =
      /kept-exports|bank-side|known-receipts|reading-items|reading-step|sheet-lines|store-items|\breadingStep\b|\bKnownReceipts\b|\bstoreReadingItems\b/;
    const naming = files.filter((f) => !own.includes(f) && names.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    // A receipt's page reads by what the step is made of, and never names the step.
    const page = `${inbox}/receipt-look.ts`;
    // The scan store takes the import record's name from there, and stored-scan.test.ts says who reaches it.
    const others = ["by-hand-look", "by-hand", "drive-scan-store"].map((name) => `${inbox}/${name}.ts`);
    // The run that has the step: tests/app-bring-in.test.ts.
    const run = `${inbox}/bring-in.ts`;
    // A Missing Receipt Form goes by the bank's kept exports, and asks whether a booking has its vendor's name (bank-side).
    const records = `${inbox}/records.ts`;
    const forms = `${inbox}/form-bookings.ts`;
    // The rule offer reads the bank's exports, and nothing of the step.
    const offers = "src/app/server/line-bookings.ts";
    expect(naming.sort()).toEqual([offers, "src/sandbox/reading-check.ts", run, ...others, forms, page, records]);
    expect(readFileSync(join(REPO_ROOT, page), "utf8")).not.toMatch(/reading-items|reading-step|\breadingStep\b/);
    const importers = [...fileEdges("src").edges, ...fileEdges("scripts").edges].filter((e) => own.includes(e.to));
    expect(new Set(importers.map((e) => e.from).filter((f) => !own.includes(f)))).toEqual(new Set(naming));
  });
});
