// A program's receipt folders and finance sheet on the fakes, with stores over them as each Mac has one. Synthetic data
// only.

import { createHash } from "node:crypto";
import { monthFolderPath, receiptsInboxPath, resolveDriveTarget } from "../../src/shared/config";
import type { DriveFile } from "../../src/shared/google/drive";
import { type FakePorts, fakePorts } from "../../src/sandbox/fakes/ports";
import { cell, sheetRow } from "../../src/sandbox/fakes/sheets";
import { DriveScanStore, type DriveScanStorePorts } from "../../src/tools/receipts-inbox/drive-scan-store";
import { memoryScanDisk } from "../../src/sandbox/fakes/scan-disk";
import type { ManifestEntry } from "../../src/tools/receipts-inbox/manifest";
import type { ScanDisk } from "../../src/tools/receipts-inbox/scan-disk";
import type { LoadedScans, ReadBy, ScanStore } from "../../src/tools/receipts-inbox/scans";
import { filledCell } from "../amazon-receipts-fakes";
import { DEMO_PROGRAM } from "./log-rows";

export const YEAR = 2026;
export const OCTOBER = "(10) October 2026";
export const CACHE = "/mac/receipts";
const FINANCE = "demo-test-copy";
const TARGET = resolveDriveTarget(DEMO_PROGRAM, {});
const INBOX = receiptsInboxPath(DEMO_PROGRAM, TARGET, YEAR);

/** Each folder's path, by what it's for; a month by its number. */
export const PATHS = {
  inbox: INBOX,
  month: (n: number) => monthFolderPath(DEMO_PROGRAM, TARGET, YEAR, n),
  duplicates: [...INBOX.slice(0, -1), "Duplicates"],
  personal: [...INBOX.slice(0, -1), "Personal cards"],
  notBusiness: [...INBOX.slice(0, -1), "Not business"],
};

export const READING = {
  vendor: "Example Bakery",
  amount: "€14.00",
  date: "05.10.2026",
  kind: "receipt",
  paidBy: "card",
} as const;

export const md5Of = (text: string): string => createHash("md5").update(text).digest("hex");

export interface StoreWorld {
  fakes: FakePorts;
  /** Another Mac's store, or another run's. `drive` stands in for some of its calls. */
  store(
    drive?: (real: DriveScanStorePorts["drive"]) => Partial<DriveScanStorePorts["drive"]>,
    onMac?: { disk: ScanDisk; localDir: string },
  ): Promise<DriveScanStore>;
  /** A PDF in a folder, whose content is its name unless said otherwise. */
  put(path: readonly string[], name: string, over?: Partial<DriveFile>, content?: string): string;
  file(id: string): DriveFile;
  /** Writes public properties as another Mac would. */
  stamp(id: string, properties: Record<string, string>): void;
  /** How many times each Drive and Sheets call was made since the last `calls()`. */
  calls(): Record<string, number>;
}

/** October has five bank lines, the last two equal; the Cash tab has three lines, two of them equal. */
export async function storeWorld(): Promise<StoreWorld> {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z") });
  const line = (date: string, vendor: string, amount: string) => sheetRow({ date, vendor, amount });
  await fakes
    .sheet(FINANCE)
    .addMonth(OCTOBER, [
      line("05.10.2026", "Example Bakery", "€14.00"),
      line("06.10.2026", "Example Books", "€20.00"),
      line("07.10.2026", "Example Garage", "€30.00"),
      line("08.10.2026", "Example Trams", "€3.00"),
      line("08.10.2026", "Example Trams", "€3.00"),
    ]);
  const cash = (date: string, amount: string) =>
    [date, "Example Market", amount, "", "CASH PAYMENT", "", ""].map((text) => cell(text));
  await fakes
    .sheet(FINANCE)
    .addTab("Cash", [cash("09.10.2026", "€5.00"), cash("09.10.2026", "€5.00"), cash("10.10.2026", "€6.00")]);

  let counts: Record<string, number> = {};
  const counted = <T extends object>(name: string, of: T): T =>
    new Proxy(of, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const call = `${name}.${String(key)}`;
          counts[call] = (counts[call] ?? 0) + 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });

  const world: StoreWorld = {
    fakes,
    async store(over, { disk, localDir } = { disk: memoryScanDisk(fakes.disk), localDir: CACHE }) {
      const { driveId, findFolder, findFolders, listFiles, getFile, download } = counted("drive", fakes.drive);
      const drive = { driveId, findFolder, findFolders, listFiles, getFile, download };
      return new DriveScanStore(
        { drive: { ...drive, ...over?.(drive) }, sheets: counted("sheet", fakes.sheet(FINANCE)), disk },
        { program: DEMO_PROGRAM, target: TARGET, year: YEAR, localDir },
      );
    },
    put(path, name, over = {}, content = name) {
      const file = fakes.drive.putFile(fakes.drive.addPath(path), name, Buffer.from(content));
      Object.assign(file, over);
      return file.id;
    },
    file: (id) => fakes.drive.files.find((f) => f.id === id)!,
    stamp(id, properties) {
      const file = world.file(id);
      file.properties = { ...file.properties, ...properties };
    },
    calls() {
      const now = counts;
      counts = {};
      return now;
    },
  };
  return world;
}

/** Puts a chip to the file in an October row, 1-based, as filing does. */
export function chip(w: StoreWorld, row: number, fileId: string): void {
  w.fakes.sheet(FINANCE).tab(OCTOBER).grid[row - 1]![5] = filledCell(fileId);
}

export const october = (w: StoreWorld) => w.fakes.sheet(FINANCE).tab(OCTOBER).grid;

export const entryOf = (scans: Pick<LoadedScans, "manifest">, id: string): ManifestEntry =>
  scans.manifest.entries.find((e) => e.fileId === id)!;

/** Loads, changes the entries it is told to and puts what each then carries on its file, where it lies. */
export async function change(
  w: StoreWorld,
  store: ScanStore,
  changes: Record<string, Partial<ManifestEntry>>,
  by?: ReadBy,
): Promise<void> {
  const scans = await store.load();
  decide(scans, changes);
  const carried: [string, Record<string, string>][] = [];
  for (const id of Object.keys(changes)) carried.push([id, await scans.propertiesOf(id, PATHS.inbox, by)]);
  for (const [id, properties] of carried) w.stamp(id, properties);
}

/** Changes the entries it is told to; a value that is undefined is taken off. */
export function decide(
  scans: Pick<LoadedScans, "manifest">,
  changes: Record<string, Partial<Record<keyof ManifestEntry, unknown>>>,
): void {
  for (const [id, values] of Object.entries(changes)) {
    const entry = entryOf(scans, id);
    Object.assign(entry, values);
    for (const key of Object.keys(values) as (keyof ManifestEntry)[]) if (values[key] === undefined) delete entry[key];
  }
}

/** The move an action makes, with its log left out: `carried` is what `propertiesOf` gave. */
export async function moveTo(
  w: StoreWorld,
  id: string,
  path: readonly string[],
  carried: Record<string, string> = {},
): Promise<void> {
  const [from, to] = [w.file(id).parents![0]!, w.fakes.drive.addPath(path)];
  const properties = Object.keys(carried).length > 0 ? { properties: carried } : {};
  await w.fakes.drive.moveFile(id, { from, to, name: w.file(id).name, ...properties });
}
