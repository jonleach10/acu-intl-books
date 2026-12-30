// The duplicate-scan run: folders and tabs in through ports, a report out through a port.
// No Google calls here; the caller wires the ports to Drive, the sheet, the manifest file and the reports folder.

import { parseMonthTab } from "../../shared/tabs";
import { planCashBalance, unaccountedFrom } from "../cash-balance/balance";
import type { Manifest } from "../receipts-inbox/manifest";
import { buildReport } from "./report";
import { type DuplicateScan, type ScanFolder, type ScanTab, isCashTab, scanDuplicates } from "./scan";

export interface DuplicateScanPorts {
  /** The month folders that exist for the year, with their files. */
  listFolders(year: number): Promise<ScanFolder[]>;
  /** The month tabs and the Cash tab, with cells. */
  readTabs(): Promise<ScanTab[]>;
  /** The receipts-inbox manifest, or null when there is none. */
  loadManifest(): Manifest | null;
  reportExists(name: string): boolean;
  /** Writes the report and returns its path. */
  writeReport(name: string, text: string): string;
}

export interface DuplicateScanOptions {
  year: number;
  sheetLabel: string;
  driveLabel: string;
  isProduction: boolean;
  /** YYYY-MM-DD, for the report and its file name. */
  today: string;
}

export interface DuplicateScanOutcome {
  result: DuplicateScan;
  folderCount: number;
  fileCount: number;
  reportPath: string;
  reportText: string;
  /** The cash-balance report's unaccounted figure (planCashBalance), in cents. */
  cashUnaccountedCents: number;
}

export async function runDuplicateScan(ports: DuplicateScanPorts, opts: DuplicateScanOptions): Promise<DuplicateScanOutcome> {
  const folders = await ports.listFolders(opts.year);
  const tabs = await ports.readTabs();
  const manifest = ports.loadManifest();
  const result = scanDuplicates(folders, tabs, manifest);
  const { totals } = planCashBalance({
    cashCells: tabs.find((t) => isCashTab(t.title))?.cells ?? [],
    monthTabs: tabs.filter((t) => parseMonthTab(t.title)),
    manifest: manifest?.entries ?? [],
  });
  const cashUnaccountedCents = totals.unaccountedCents;
  const cashUnaccounted = { cents: cashUnaccountedCents, from: unaccountedFrom(totals) };

  const reportText = buildReport(result, { today: opts.today, sheetLabel: opts.sheetLabel, driveLabel: opts.driveLabel, folderCount: folders.length, cashUnaccounted }).toString();
  const base = `duplicate-scan-${opts.today}${opts.isProduction ? "" : "-test-copy"}`;
  let name = `${base}.md`;
  for (let n = 2; ports.reportExists(name); n++) name = `${base}-${n}.md`;
  const reportPath = ports.writeReport(name, reportText);

  return { result, folderCount: folders.length, fileCount: folders.reduce((s, f) => s + f.files.length, 0), reportPath, reportText, cashUnaccountedCents };
}
