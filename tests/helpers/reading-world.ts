// Receipts waiting in the inbox of the scan store's world, and what the Mac's reader makes of each picture. Every Mac has a
// disk of its own. Synthetic data only.

import { MemoryDisk } from "../../src/sandbox/fakes/disk";
import { FakeMacText } from "../../src/sandbox/fakes/mac-text";
import { memoryScanDisk } from "../../src/sandbox/fakes/scan-disk";
import { cell } from "../../src/sandbox/fakes/sheets";
import { parseDate } from "../../src/shared/dates";
import type { DriveFile } from "../../src/shared/google/drive";
import type { MacTextResult } from "../../src/shared/reading/mac-text";
import type { BankBookings } from "../../src/tools/import-bank-statement/kept-exports";
import type { DriveScanStore } from "../../src/tools/receipts-inbox/drive-scan-store";
import { type KnownContext, KnownReceipts } from "../../src/tools/receipts-inbox/known-receipts";
import type { ScanDisk } from "../../src/tools/receipts-inbox/scan-disk";
import { CACHE, october, PATHS, storeWorld, type StoreWorld } from "./scan-store-world";

export const CONTEXT: KnownContext = {
  rules: [],
  personalCards: ["0007"],
  today: parseDate("14.11.2026"),
  oldestYear: null,
  named: new Map(),
};

/** Three of October's bank lines, as their receipts read. */
export const BAKERY = "Example Bakery\n05.10.2026 09:42\nRolls 14,00\nSumme 14,00 EUR\nKartenzahlung";
export const BOOKS = "Example Books\n06.10.2026\nSumme 20,00 EUR\nKartenzahlung";
export const GARAGE = "Example Garage\n07.10.2026\nSumme 30,00 EUR\nKartenzahlung";
/** No bank line has its vendor, its amount or its day. */
export const UNKNOWN_SHOP = "Example Florist\n12.11.2026\nSumme 47,11 EUR\nKartenzahlung";

export interface Mac {
  store: DriveScanStore;
  reader: FakeMacText;
  disk: ScanDisk;
  /** The files on its disk. */
  files: Map<string, Uint8Array>;
  /** What a run on this Mac starts with: nothing in memory. `bank`: none of the bank's exports is kept, by default. */
  known(bank?: BankBookings): KnownReceipts;
}

export const NO_EXPORTS: BankBookings = { of: async () => ({ bookings: [], isWhole: true }) };

export interface ReadingWorld extends StoreWorld {
  /** A picture in the inbox, with what the Mac's reader finds on it; its file ID. */
  picture(name: string, says: string | MacTextResult, over?: Partial<DriveFile>): string;
  /** One more Mac. `drive` stands in for some of its calls to Drive. */
  mac(drive?: Parameters<StoreWorld["store"]>[0]): Promise<Mac>;
}

export async function readingWorld(): Promise<ReadingWorld> {
  const w = await storeWorld();
  const answers: Record<string, MacTextResult> = {};
  return Object.assign(w, {
    picture(name: string, says: string | MacTextResult, over: Partial<DriveFile> = {}) {
      const id = w.put(PATHS.inbox, `${name}.pdf`, over);
      answers[`${CACHE}/${id}.pdf`] = typeof says === "string" ? { ok: true, pages: [says] } : says;
      return id;
    },
    async mac(drive?: Parameters<StoreWorld["store"]>[0]) {
      const memory = new MemoryDisk();
      const disk = memoryScanDisk(memory);
      const store = await w.store(
        (real) => ({
          // The fake Drive writes to the one disk of its world.
          download: async (fileId, path) => {
            await real.download(fileId, path);
            await memory.writeFile(path, await w.fakes.disk.readFile(path));
          },
          ...drive?.(real),
        }),
        { disk, localDir: CACHE },
      );
      const reader = new FakeMacText(answers);
      return {
        store,
        reader,
        disk,
        files: memory.files,
        known: (bank = NO_EXPORTS) => new KnownReceipts({ scans: store, mac: reader, disk, bank }),
      };
    },
  });
}

/** Adds a bank line to October. */
export function book(w: StoreWorld, date: string, vendor: string, amount: string): void {
  october(w).push([date, vendor, amount, "", "", "", ""].map((text) => cell(text)));
}
