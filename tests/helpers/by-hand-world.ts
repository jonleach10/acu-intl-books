// The admin's own filings on the file step's small program: each click looks, checks and writes as the app's single action
// does, on ports of its own through the log. Any one call to Google can be made to fail. Synthetic data only.

import { parseDate } from "../../src/shared/dates";
import { type RowSubject } from "../../src/shared/items/key";
import {
  type FoundItem,
  ITEM_COLUMNS,
  ITEMS_TAB,
  lineTexts,
  newLine,
  readLines,
  rowOf,
  stateOf,
  type StoredLine,
} from "../../src/shared/items/line";
import { resolveDriveTarget, type SpreadsheetTarget } from "../../src/shared/config";
import { GivenIds } from "../../src/shared/given-ids";
import { ItemReader, ItemStore } from "../../src/shared/items/store";
import type { Ports } from "../../src/shared/ports";
import type { MacTextResult } from "../../src/shared/reading/mac-text";
import { startSteps } from "../../src/shared/run-steps";
import { adminOverwrite } from "../../src/shared/write-path/admin-overwrite";
import { withLog } from "../../src/shared/write-path/run";
import { FakeMacText } from "../../src/sandbox/fakes/mac-text";
import { memoryScanDisk } from "../../src/sandbox/fakes/scan-disk";
import { cell, headerRow } from "../../src/sandbox/fakes/sheets";
import {
  type Ask,
  checkByHand,
  type CheckedByHand,
  type NoPlan,
  type Plan,
  planByHand,
  type WrittenByHand,
  writeByHand,
} from "../../src/tools/receipts-inbox/by-hand";
import { type ByHandOn, linesOf, type LineName, lookByHand } from "../../src/tools/receipts-inbox/by-hand-look";
import { DriveScanStore } from "../../src/tools/receipts-inbox/drive-scan-store";
import { KeptExports } from "../../src/tools/import-bank-statement/kept-exports";
import { KnownReceipts } from "../../src/tools/receipts-inbox/known-receipts";
import { readingStep, type ReadingStepResult } from "../../src/tools/receipts-inbox/reading-step";
import type { ScanDecisions } from "../../src/tools/receipts-inbox/scans";
import { DriveScans, inboxOf, type Line, type StepWorld, stepWorld } from "./file-step-world";
import { DEMO_PERSON, demoContext } from "./log-rows";

const LOCAL = "/sandbox/local/receipts-inbox";

export interface HandWorld extends StepWorld {
  /** The open finance sheets, the world's own first. */
  sheetsOf: { year: number; sheet: SpreadsheetTarget }[];
  /** What the Mac's reader finds in each file, by its path. */
  says: Record<string, MacTextResult>;
  /** Whether a run, or the other Mac's click, holds the run lock. */
  isLocked?: boolean;
  /** What this Mac's clicks made. */
  folders: GivenIds;
}

export async function handWorld(lines: Line[]): Promise<HandWorld> {
  const w = await stepWorld(lines);
  await w.ports.sheet(w.tool.id).addTab(ITEMS_TAB, [headerRow([...ITEM_COLUMNS])]);
  return { ...w, sheetsOf: [{ year: 2026, sheet: w.finance }], says: {}, folders: new GivenIds() };
}

/** A picture in the inbox with no reading stored, as most receipts are; its file ID. */
export function picture(
  w: HandWorld,
  name: string,
  says: string | MacTextResult,
  decisions: ScanDecisions = {},
): string {
  const { id } = w.drive.putFile(inboxOf(w), `${name}.pdf`, Buffer.from(name));
  w.stored.set(id, { read: null, decisions });
  say(w, id, says);
  return id;
}

/** What the Mac's reader finds in the file from now on: what was read of any file before is forgotten. */
export function say(w: HandWorld, id: string, says: string | MacTextResult): void {
  w.says[`${LOCAL}/${id}.pdf`] = typeof says === "string" ? { ok: true, pages: [says] } : says;
  for (const path of [...w.ports.disk.files.keys()]) if (path.endsWith(".text.json")) w.ports.disk.files.delete(path);
}

/** Puts what `stored` says on the files, once: from here on they say what the clicks leave on them. */
export async function settle(w: HandWorld): Promise<void> {
  await new DriveScans(w).load();
  w.stored.clear();
}

type Reads = Pick<Ports, "openSheets" | "openDrive" | "now">;

/** The app's scan store on these ports, reading what is on the files. */
export function storeOn(w: HandWorld, ports: Reads, { year, sheet } = w.sheetsOf[0]!): DriveScanStore {
  const drive = <K extends "findFolder" | "findFolders" | "listFiles" | "getFile" | "download">(name: K) =>
    (async (...args: never[]) =>
      ((await ports.openDrive())[name] as (...a: never[]) => unknown)(...args)) as unknown as (typeof w.drive)[K];
  return new DriveScanStore(
    {
      drive: {
        driveId: w.drive.driveId,
        findFolder: drive("findFolder"),
        findFolders: drive("findFolders"),
        listFiles: drive("listFiles"),
        getFile: drive("getFile"),
        download: drive("download"),
      },
      sheets: {
        listTabs: async () => (await ports.openSheets(sheet)).listTabs(),
        readTabs: async (titles) => (await ports.openSheets(sheet)).readTabs(titles),
      },
      disk: memoryScanDisk(w.ports.disk),
    },
    { program: w.program, target: resolveDriveTarget(w.program, {}), year, localDir: LOCAL },
  );
}

const readerOn = (w: HandWorld, ports: Reads) => ({
  scans: storeOn(w, ports),
  mac: new FakeMacText(w.says),
  disk: memoryScanDisk(w.ports.disk),
  bank: {
    of: async (...asked: Parameters<KeptExports["of"]>) => {
      const target = resolveDriveTarget(w.program, {});
      return new KeptExports(await ports.openDrive(), { program: w.program, target }).of(...asked);
    },
  },
});

/** The reading step of a run on what is there now. `store` puts what it plans on the Needs attention tab, as a run will. */
export async function readStep(w: HandWorld, { store = false } = {}): Promise<ReadingStepResult> {
  const given: ReadingStepResult[] = [];
  const step = readingStep(
    { ...readerOn(w, w.ports), sheets: w.sheetsOf.map((y) => w.ports.sheet(y.sheet.id)) },
    {
      program: w.program,
      rules: [],
      arrived: new Map(),
      stored: await new ItemReader(w.ports.sheet(w.tool.id)).read(),
      today: parseDate("14.11.2026"),
    },
    async (result) => void given.push(result),
  );
  const { message } = await startSteps([step], { lock: { step: async () => "held" as const }, emit: () => {} }).done;
  const [result] = given;
  if (result === undefined) throw new Error(`The step gave no result: ${message}`);
  if (!store) return result;
  const run = `20261114-1820${String(w.runs++).padStart(2, "0")}-a1b2c3`;
  const ports = withLog(w.ports, demoContext(w.tool, { run, via: "app" }));
  const items = await ItemStore.open(ports, w.tool);
  const at = "2026-11-14T18:20:00+01:00";
  const lines = result.raise.map(({ label, ...item }) => ({ ...newLine(item, at), label }));
  await ports.under("items", "Receipts read", (changeId) =>
    items.replace([...result.replaces, ...result.settle.map((s) => s.line)], lines, {
      how: "Read again",
      at,
      by: { run },
      change: changeId(),
    }),
  );
  return result;
}

export function onOf(w: HandWorld, ports: Reads = w.ports): ByHandOn {
  return {
    years: w.sheetsOf.map((y) => ({ ...y, scans: storeOn(w, ports, y) })),
    tool: w.tool,
    record: null,
    drive: resolveDriveTarget(w.program, {}),
    production: false,
    program: w.program,
    aliases: w.aliases,
    receipts: new KnownReceipts(readerOn(w, ports)),
    arrived: new Map(),
    contents: new Map(w.drive.files.map((f) => [f.id, f.md5Checksum!])),
    mergedDir: "/sandbox/local/merged",
  };
}

export const planNow = async (w: HandWorld, ask: Ask): Promise<Plan | NoPlan> =>
  planByHand(await lookByHand(w.ports, onOf(w)), ask);

export interface Clicked {
  checked: CheckedByHand;
  written: WrittenByHand | null;
}

/** One click. `between` runs after its check, just before its write; `ports` stand in for the program's. */
export async function click(
  w: HandWorld,
  ask: Ask,
  mark: string,
  { between = () => {}, ports = w.ports }: { between?: () => unknown; ports?: Ports } = {},
): Promise<Clicked> {
  const on = onOf(w, ports);
  const checked = await checkByHand(ports, on, ask, mark);
  if (!checked.ok) return { checked, written: null };
  await between();
  const run = `20261114-1720${String(w.runs++).padStart(2, "0")}-a1b2c3`;
  const logged = withLog(ports, demoContext(w.tool, { run, via: "app", holdsLock: false, why: "A click" }));
  const by = {
    person: DEMO_PERSON,
    overwrite: adminOverwrite(checked.seen),
    mergePdfs: w.ports.mergePdfs,
    folders: w.folders,
    whileLocked: async <T>(make: () => Promise<T>) => {
      if (w.isLocked) return { refused: "A run is going" };
      w.isLocked = true;
      try {
        return { made: await make() };
      } finally {
        w.isLocked = false;
      }
    },
  };
  return { checked, written: await writeByHand(logged, on, checked.go, by) };
}

/** Plans and clicks, as the page does. */
export async function doIt(w: HandWorld, ask: Ask): Promise<{ plan: Plan; written: WrittenByHand }> {
  const plan = await planNow(w, ask);
  if (!plan.ok) throw new Error(plan.why);
  const { checked, written } = await click(w, ask, plan.mark);
  if (written === null) throw new Error(checked.ok ? "Not written" : checked.why);
  return { plan, written };
}

/**
 * The ports, whose `n`th call to Google from now fails, before it lands or after; or lets
 * something else happen first. `count` has them all, in `order` too.
 */
export function breaking(w: HandWorld, n: number, when: "before it lands" | "after it lands" | (() => Promise<void>)) {
  const count = { calls: 0, byName: {} as Record<string, number>, order: [] as string[] };
  const on = <T extends object>(name: string, of: T): T =>
    new Proxy(of, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          const mine = ++count.calls;
          const call = `${name}.${String(key)}`;
          count.byName[call] = (count.byName[call] ?? 0) + 1;
          count.order.push(call);
          if (mine === n && when === "before it lands") throw new Error("Google is down");
          if (mine === n && typeof when === "function") await when();
          // A copy, as Google's answer is: the fake Drive gives its files themselves, which would show what changes later.
          const answer = structuredClone(await (value as (...a: unknown[]) => unknown).apply(target, args));
          if (mine === n && when === "after it lands") throw new Error("The answer was lost");
          return answer;
        };
      },
    });
  const names = new Map([[w.tool.id, "tool"], ...w.sheetsOf.map((y) => [y.sheet.id, "sheet"] as const)]);
  const ports: Ports = {
    ...w.ports,
    openDrive: async () => on("drive", w.drive),
    openSheets: async (target) => on(names.get(target.id) ?? "log", w.ports.sheet(target.id)),
  };
  return { ports, count };
}

/** The bank line in a row of a month tab, 1-based, as a page names it. */
export function lineAt(w: HandWorld, title: string, row: number, { year, sheet } = w.sheetsOf[0]!): LineName {
  const tab = { title, sheetId: 0, cells: w.ports.sheet(sheet.id).tab(title).grid };
  const found = linesOf({ year, sheet }, tab, w.program);
  return found.find((l) => l.row.rowIndex === row - 1)!.name;
}

/** Puts an open item about a scan on the Needs attention tab. */
export function openItem(w: HandWorld, kind: number, fileId: string, over: Partial<FoundItem> = {}, second = 0): void {
  const { grid } = w.ports.sheet(w.tool.id).tab(ITEMS_TAB);
  const found: FoundItem = {
    key: { kind, subject: { type: "file", fileId }, fingerprint: null },
    month: { year: 2026, month: 10 },
    what: "Example Bakery, 05.10.2026, €13.40",
    where: "Receipts inbox",
    waitFrom: kind === 2 ? parseDate("10.10.2026") : null,
    holds: null,
    ...over,
  };
  const texts = lineTexts(newLine(found, `2026-11-10T09:00:0${second}.000+01:00`));
  grid.push(rowOf(texts, ITEM_COLUMNS).map((text) => cell(text)));
}

export const itemLines = (w: HandWorld): StoredLine[] =>
  readLines(w.ports.sheet(w.tool.id).tab(ITEMS_TAB).grid).filter((l): l is StoredLine => l.known);

/** Each item line about files: its kind, its state and the file. */
export const itemsNow = (w: HandWorld): [kind: number, state: string, fileId: string][] =>
  itemLines(w).map((l) => [l.key.kind, stateOf(l), (l.key.subject as { fileId: string }).fileId]);

/** The open items as a run gives them to the step. */
export const openNow = (w: HandWorld) =>
  itemsNow(w).flatMap(([kind, state, fileId]) => (state === "open" ? [{ kind, fileId }] : []));

/** All that a click may change: the finance sheets, the items and Drive, without the log. */
export function everything(w: HandWorld): string {
  return JSON.stringify([
    w.sheetsOf.map((y) => w.ports.sheet(y.sheet.id).tabs.map((t) => [t.title, t.grid])),
    w.ports.sheet(w.tool.id).tab(ITEMS_TAB).grid,
    w.drive.files.filter((f) => !f.name.startsWith("Log ")),
  ]);
}

export type { RowSubject };
