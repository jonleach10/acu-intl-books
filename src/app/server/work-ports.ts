// What the app gives the code that works on the program's records: a run's check, preview and steps, and an admin's
// single action. All four get the finance sheets as one, the program and where it works, so one planner serves them
// all. Only the ports differ: a check and a preview get ports that refuse every write, and the rest write through the
// log.

import type { DriveTarget, SpreadsheetTarget } from "../../shared/config";
import type { YearSheet } from "../../shared/finance-sheets/open";
import { PlainError } from "../../shared/plain-error";
import type { Ports, SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { DRIVE_METHODS } from "../../shared/write-path/drive";
import { GMAIL_METHODS } from "../../shared/write-path/gmail";
import { type LoggedPorts, SHEETS_METHODS } from "../../shared/write-path/run";

/** Where the program's records are, for code that needs more than the finance sheets as one. */
export interface Targets {
  /**
   * Each open finance sheet by itself, one a year, oldest first: an import writes one at a time, and an old import
   * record is looked for in each. Never take the first for the only one.
   */
  financeSheets: readonly YearSheet[];
  /** The tool spreadsheet, the one that holds the run lock. */
  tool: SpreadsheetTarget;
  /** Where receipts go. Throws, naming the setting, on a test copy with no test folder: only work that needs Drive stops. */
  drive: () => DriveTarget;
}

/** The program's ports for work that only reads. */
export type ReadPorts = Pick<Ports, "openSheets" | "openDrive" | "openGmail" | "now">;

/**
 * The ports that write, each write logged first. A run's own rows in the log (`start`, `finish`) are the app's to write,
 * and its Amazon session the app's to open and close. Claude's sign-in is never checked during a run.
 */
export type WritePorts = Omit<LoggedPorts, "start" | "finish" | "openAmazon" | "amazonSession" | "claudeSession">;

interface Work {
  /** The open finance sheets as one, on the same footing as `ports`. */
  sheets: SheetsPorts;
  program: Program;
  targets: Targets;
}

export interface ReadWork extends Work {
  ports: ReadPorts;
}

export interface WriteWork extends Work {
  ports: WritePorts;
}

/** Why a run or an action doesn't go ahead, for the screen that asked. `body` is the answer, and always has a sentence. */
export interface Refusal {
  status: 404 | 409 | 410 | 422;
  body: { error: string; [more: string]: unknown };
}

/** What a check says: go on, with what it worked out, or why not. */
export type CheckAnswer<T> = { go: T } | { refuse: Refusal };

/** What a check says when something in it tries to write: it never reaches Google. */
export const CHECK_WRITE = "A check only reads, but it tried to write";

/** Two things to say, as two sentences; the first alone when there is no second. */
export function sentences(first: string, next: string): string {
  return next === "" ? first : `${first.replace(/\.?$/, ".")} ${next}`;
}

/** The ports with every write refused by `sentence` before it reaches Google, and every read passed straight through. */
export function readOnlyPorts(ports: ReadPorts, sentence: string): ReadPorts {
  return {
    openSheets: async (target) => readOnly(await ports.openSheets(target), SHEETS_METHODS, sentence),
    openDrive: async () => readOnly(await ports.openDrive(), DRIVE_METHODS, sentence),
    openGmail: async () => readOnly(await ports.openGmail(), GMAIL_METHODS, sentence),
    now: () => ports.now(),
  };
}

/** One port by the write path's own table of its methods, so a method added there is a read or refused here too. */
function readOnly<P extends object>(port: P, methods: Record<keyof P, "read" | "write">, sentence: string): P {
  const refuse = async (): Promise<never> => {
    throw new PlainError(sentence);
  };
  const only: Partial<Record<keyof P, unknown>> = {};
  for (const name of Object.keys(methods) as (keyof P)[]) {
    const own = port[name];
    if (methods[name] === "write") only[name] = refuse;
    else only[name] = typeof own === "function" ? (own.bind(port) as unknown) : own;
  }
  return only as P;
}
