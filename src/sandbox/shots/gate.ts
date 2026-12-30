// Holding the app's run at a step, so a shot can show a run that is going (docs/sandbox.md, Stage 2). In the sandbox
// every port answers at once, so a run would end before the browser could see it. The gate wraps the finance sheet:
// the app's "Mark rows that need no receipt" does one month tab per step, in the sheet's order, and reads the tab
// first, so holding that read holds the run inside the step. It changes no fake and no run code: the run checks for
// Stop between steps, as it does for a slow real one, so a held run shows what a slow run shows.
//
// Undo Last Run reads the tabs before it starts, for its preview and its check, so a gate for it holds the next write
// instead: the first one of its first step. The admin's save of a bank line reads them for its check too.
//
// Looking for the vendor rule that a save may be worth reads the kept bank exports, which nothing else on a month's page
// does, so a gate for it holds the look for their folder.
//
// Bring In Receipts reads no month tab by itself, so a gate for it holds one of the receipts instead, in its second step,
// just as its PDF is to be fetched: that comes once for each, and the Mac's reader isn't asked for one with text of its own.

import type { DrivePorts, SheetsPorts } from "../../shared/ports";
import { monthTabs } from "../../tools/receipts-inbox/no-receipt";
import type { ReceiptsOnThisMac } from "../../tools/receipts-inbox/receipt-look";

export class RunGate {
  /** The finance sheet as the app's run reads it, through the gate. */
  readonly sheets: SheetsPorts;
  /** Resolves once the run is held: it has started the step and waits on its read. */
  reached: Promise<void> = Promise.resolve();
  private tab: string | null = null;
  /** Which write, or receipt to be fetched, is held, counted from now; 0 for none. */
  private next = 0;
  private opened: Promise<void> = Promise.resolve();
  private open: () => void = () => {};
  private arrive: () => void = () => {};

  constructor(
    private readonly finance: SheetsPorts,
    private readonly holds: "read" | "write" | "receipt" | "exports" = "read",
  ) {
    this.sheets = {
      overview: () => finance.overview(),
      listTabs: () => finance.listTabs(),
      contents: (part) => finance.contents(part),
      readCells: async (title, range) => {
        if (title === this.tab) {
          this.tab = null;
          this.arrive();
          await this.opened;
        }
        return finance.readCells(title, range);
      },
      // The screens' read, never the run's, so it isn't held.
      readTabs: (titles) => finance.readTabs(titles),
      readValidation: (title, column) => finance.readValidation(title, column),
      writeCells: async (sheetId, writes) => {
        await this.held("write");
        return finance.writeCells(sheetId, writes);
      },
      batchUpdate: async (requests) => {
        await this.held("write");
        return finance.batchUpdate(requests);
      },
      addTab: (title) => finance.addTab(title),
    };
  }

  /** The folder of the receipts' PDFs through the gate. */
  disk(disk: ReceiptsOnThisMac["disk"]): ReceiptsOnThisMac["disk"] {
    return {
      ...disk,
      make: async (path) => {
        if (path.endsWith(".pdf")) await this.held("receipt");
        return disk.make(path);
      },
    };
  }

  /** Has this Drive look for the folder of the kept bank exports through the gate. */
  exportsIn(drive: Pick<DrivePorts, "findFolder">, folder: string): void {
    const findFolder = drive.findFolder.bind(drive);
    drive.findFolder = async (parent, name) => {
      if (name === folder) await this.held("exports");
      return findFolder(parent, name);
    };
  }

  private async held(by: "write" | "receipt" | "exports"): Promise<void> {
    if (this.next === 0 || this.holds !== by) return;
    if (--this.next > 0) return;
    this.arrive();
    await this.opened;
  }

  /**
   * Holds the next run in its step `step` (1-based), once, until `release`. A gate that holds a write or the kept exports
   * knows only step 1, and one that holds a receipt only step 2, at the `receipt` given, from 1.
   */
  async hold(step: number, receipt = 1): Promise<void> {
    if (this.holds === "write" || this.holds === "exports") {
      if (step !== 1) throw new Error(`An undo can be held in step 1 only, not in step ${step}`);
      this.next = 1;
    } else if (this.holds === "receipt") {
      if (step !== 2) throw new Error(`Bring In Receipts can be held in step 2 only, not in step ${step}`);
      this.next = receipt;
    } else {
      const tabs = await monthTabs(this.finance);
      const tab = tabs[step - 1];
      if (tab === undefined)
        throw new Error(`The app's run has no step ${step}: the sheet has ${tabs.length} month tabs`);
      this.tab = tab.title;
    }
    this.opened = new Promise((resolve) => (this.open = resolve));
    this.reached = new Promise((resolve) => (this.arrive = resolve));
  }

  /** Lets the held run go on. */
  release(): void {
    this.tab = null;
    this.next = 0;
    this.open();
  }
}
