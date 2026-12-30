// The fake port factory: a program's ports over the in-memory fakes, for the sandbox and the tests. One
// fake sheet per spreadsheet ID (FakeSpreadsheets), one fake Drive, fake Gmail, a fake print and merge in place of Chromium
// and the real merge, all sharing one in-memory disk, and a fixed clock. Amazon is the port it is given
// (the sandbox's replay port), else an empty FakeAmazon; the app's Amazon profile is a FakeAmazonSession, with no
// profile unless one is given; Claude Code's sign-in is a FakeClaudeSession, not installed unless one is given. The
// fakes are exposed beside the ports, so a test or the sandbox can load them and look at them afterwards.

import type { AmazonPort } from "../../tools/amazon-receipts/run";
import type { Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { FakeAmazon } from "./amazon";
import { FakeAmazonSession } from "./amazon-session";
import { FakeClaudeSession } from "./claude-session";
import { FakeClock } from "./clock";
import { MemoryDisk } from "./disk";
import { FakeInboxDrive } from "./drive";
import { FakeGmail } from "./gmail";
import { FakeMerge } from "./merge";
import { FakePrint } from "./print";
import type { FakeSheets } from "./sheets";
import { FakeSpreadsheets } from "./spreadsheets";

/** The fixed clock's instant when none is given. */
const FIXED_NOW = "2026-01-01T00:00:00.000Z";

export interface FakePortOptions {
  /** The clock's starting instant; it stands still until a test moves it on. */
  now?: Date;
  /** The Amazon port; an empty FakeAmazon when absent. */
  amazon?: AmazonPort;
  /** The signed-in account whoAmI gives. */
  person?: string;
  /** The app's Amazon profile; a FakeAmazonSession with no profile when absent. */
  amazonSession?: FakeAmazonSession;
  /** Claude Code's sign-in on this Mac; a FakeClaudeSession that isn't installed when absent. */
  claudeSession?: FakeClaudeSession;
}

/** The demo's signed-in account. */
const DEMO_PERSON = "Demo admin (admin@example.org)";

export interface FakePorts extends Ports {
  /** Every fake spreadsheet, by ID: what openSheets opens. */
  spreadsheets: FakeSpreadsheets;
  /** The fake sheet for a spreadsheet ID, made empty on first use. */
  sheet(id: string): FakeSheets;
  disk: MemoryDisk;
  drive: FakeInboxDrive;
  gmail: FakeGmail;
  amazon: AmazonPort;
  amazonSession: FakeAmazonSession;
  claudeSession: FakeClaudeSession;
  merge: FakeMerge;
  print: FakePrint;
  clock: FakeClock;
}

/** The program's ports over the fakes. The fakes hold no program setting, so the program only names whose ports they are. */
export function fakePorts(_program: Program, opts: FakePortOptions = {}): FakePorts {
  const spreadsheets = new FakeSpreadsheets();
  const sheet = (id: string): FakeSheets => spreadsheets.sheet(id);
  const disk = new MemoryDisk();
  const drive = new FakeInboxDrive(disk);
  drive.spreadsheets = spreadsheets;
  const gmail = new FakeGmail();
  const amazon = opts.amazon ?? new FakeAmazon();
  const merge = new FakeMerge(disk);
  const print = new FakePrint();
  const clock = new FakeClock(opts.now ?? new Date(FIXED_NOW));
  drive.now = () => clock.now();
  return {
    clock,
    spreadsheets,
    sheet,
    disk,
    drive,
    gmail,
    amazon,
    merge,
    print,
    openSheets: async (target) => sheet(target.id),
    openDrive: async () => drive,
    openGmail: async () => gmail,
    openAmazon: async () => ({ port: amazon, close: async () => {} }),
    amazonSession: opts.amazonSession ?? new FakeAmazonSession(),
    claudeSession: opts.claudeSession ?? new FakeClaudeSession(),
    mergePdfs: merge.merge,
    printHtml: print.print,
    now: () => clock.now(),
    whoAmI: async () => opts.person ?? DEMO_PERSON,
  };
}
