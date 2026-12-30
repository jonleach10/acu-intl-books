// The fake spreadsheets by ID: one FakeSheets per spreadsheet, so a test or the sandbox holds the finance
// sheet, the tool spreadsheet and a log side by side. The fake port factory opens every sheet from one of these.
// Their shared journal holds every committed write of every sheet, in order, with its spreadsheet's ID, so a test
// can check that a log row went in before the write it records. Synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { FakeSheets } from "./sheets";

export interface JournalEntry {
  /** The spreadsheet written. */
  id: string;
  requests: readonly sheets_v4.Schema$Request[];
}

export class FakeSpreadsheets {
  private readonly byId = new Map<string, FakeSheets>();
  /** Every committed writeCells and batchUpdate of every sheet held, in order. */
  readonly journal: JournalEntry[] = [];
  /** A file's name in the fake Drive, a spreadsheet's too, undefined when it holds none by that ID; the drive sets it. */
  nameOf: ((id: string) => string | undefined) | null = null;

  /** The fake sheet for a spreadsheet ID, made empty on first use. */
  sheet(id: string): FakeSheets {
    if (!this.byId.has(id)) this.hold(id, new FakeSheets());
    return this.byId.get(id)!;
  }

  /** Adds a spreadsheet under a new ID: an empty one, unless given. Refuses an ID it holds. */
  add(id: string, sheets: FakeSheets = new FakeSheets()): FakeSheets {
    if (this.byId.has(id)) throw new Error(`A spreadsheet with ID ${id} already exists`);
    return this.hold(id, sheets);
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  /** The IDs held, in the order they were first used. */
  ids(): string[] {
    return [...this.byId.keys()];
  }

  private hold(id: string, sheets: FakeSheets): FakeSheets {
    sheets.onCommit = (requests) => void this.journal.push({ id, requests });
    sheets.driveName = () => this.nameOf?.(id);
    sheets.fileName = (file) => this.nameOf?.(file);
    this.byId.set(id, sheets);
    return sheets;
  }
}
