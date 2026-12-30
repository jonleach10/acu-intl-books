// The gap-export run: planner, plans and ticks in through ports, the sheet read through a narrow port,
// the JSON files out through a port. No Google calls here; the caller wires the ports to the real ones.

import { join } from "node:path";
import type { Sheets } from "../../shared/google/sheets";
import { moneyInTeller, type OpenTool, readRecord } from "../../shared/payment-side";
import { parseMonthTab } from "../../shared/tabs";
import {
  buildChecklist,
  buildGapExport,
  checkOutDir,
  type Checklist,
  type GapExport,
  type Plan,
  type PlannerGaps,
  type TabCells,
  type Tick,
} from "./export";

export interface GapExportPorts {
  sheets: Pick<Sheets, "listTabs" | "readCells">;
  /** The tool spreadsheet, when the program has one: the import record is read there once it has been copied. */
  openTool?: OpenTool;
  readText(path: string): string;
  /** File names in a folder. */
  listDir(dir: string): string[];
  write(outDir: string, plannerGapsPath: string, data: GapExport, checklist: Checklist): void;
  log(line: string): void;
  now(): Date;
}

export interface GapExportOptions {
  gapsPath: string;
  plansDir: string;
  outDir: string;
  /** Folder with one <item id>.json per tick document. */
  ticksDir?: string;
}

export interface GapExportResult {
  gaps: number;
  months: number;
  missingByMonthCount: number;
  closedTicks: number;
}

/** Reads the tick documents: one <item id>.json per tick. Other files are ignored. */
export function readTicks(ports: Pick<GapExportPorts, "readText" | "listDir">, dir: string): Map<string, Tick> {
  const ticks = new Map<string, Tick>();
  for (const f of ports.listDir(dir).filter((n) => n.endsWith(".json")).sort()) {
    let doc: Partial<Tick>;
    try {
      doc = JSON.parse(ports.readText(join(dir, f))) as Partial<Tick>;
    } catch (err) {
      throw new Error(`Tick file ${f} is not valid JSON: ${(err as Error).message}`, { cause: err });
    }
    const tick: Tick = { done: doc.done === true, by: doc.by ?? "", at: doc.at ?? "" };
    if (doc.note) tick.note = doc.note;
    if (doc.declaration === true) tick.declaration = true;
    ticks.set(f.slice(0, -5), tick);
  }
  return ticks;
}

export async function runGapExport(ports: GapExportPorts, opts: GapExportOptions): Promise<GapExportResult> {
  // Stop before reading the sheet if the out dir is the planner's folder.
  checkOutDir(opts.outDir, opts.gapsPath);

  const planner = JSON.parse(ports.readText(opts.gapsPath)) as PlannerGaps;
  const plans = new Map<string, Plan>(
    ports
      .listDir(opts.plansDir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => [f.slice(0, -5), JSON.parse(ports.readText(join(opts.plansDir, f))) as Plan]),
  );
  const ticks = opts.ticksDir ? readTicks(ports, opts.ticksDir) : undefined;

  const tabs: TabCells[] = [];
  const all = await ports.sheets.listTabs();
  for (const tab of all) {
    if (parseMonthTab(tab.title)) tabs.push({ title: tab.title, cells: await ports.sheets.readCells(tab.title) });
  }
  const record = await readRecord(ports.sheets, all, ports.openTool);

  if (record === null || record === "unreadable") {
    const why = record === null ? "No import record" : "The import record can't be read";
    ports.log(`${why}, so a payment in with no "+" and no PAYMENT or refund Category counts in the missing amount.`);
  }
  const lines = record === null || record === "unreadable" ? [] : record;
  const data = buildGapExport(tabs, planner, plans, ticks, moneyInTeller(lines));
  const checklist = buildChecklist(data.gaps, ports.now().toISOString());
  ports.write(opts.outDir, opts.gapsPath, data, checklist);

  const missingByMonthCount = data.months.reduce((s, x) => s + x.missing, 0);
  ports.log(`Wrote ${data.gaps.length} gap rows (${missingByMonthCount} by month count), ${data.months.length} months and ${checklist.items.length} checklist items to ${opts.outDir}`);
  if (ticks) {
    const n = data.closedTicks.length;
    ports.log(`${n} tick${n === 1 ? "" : "s"} closed on the sheet (the receipt has arrived)${n ? `: ${data.closedTicks.join(", ")}` : ""}`);
  }
  return { gaps: data.gaps.length, months: data.months.length, missingByMonthCount, closedTicks: data.closedTicks.length };
}
