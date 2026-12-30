// The ports one program's runs use, and the factory that builds them (docs/architecture.md). Two
// factories build them: `realPorts` (src/shared/real-ports.ts: Google, Amazon in Playwright, the real merge
// and print) and `fakePorts` (src/sandbox/fakes/ports.ts: the in-memory fakes, for the sandbox and tests).
// They are two modules because the structural guard keeps the sandbox off googleapis and Playwright, and
// one module holding both would bring them in.
//
// Each port is the union of the methods the tools pick today; a run function still takes its own narrower
// `Pick<>`. Types only here, so any module may import this one.

import type { AmazonPort, MergePort } from "../tools/amazon-receipts/run";
import type { AmazonSessionPort } from "./amazon/session";
import type { Clock } from "./clock";
import type { SpreadsheetTarget } from "./config";
import type { SharedDrive } from "./google/drive";
import type { Gmail } from "./google/gmail";
import type { Sheets } from "./google/sheets";
import type { Program } from "./program";
import type { ClaudeSessionPort } from "./reading/claude-status";

/** Every Sheets method a tool's port picks. */
export type SheetsPorts = Pick<
  Sheets,
  | "overview"
  | "listTabs"
  | "contents"
  | "readCells"
  | "readTabs"
  | "readValidation"
  | "writeCells"
  | "batchUpdate"
  | "addTab"
>;

/** Every SharedDrive method a tool's port picks. */
export type DrivePorts = Pick<
  SharedDrive,
  | "driveId"
  | "findFolder"
  | "findFolders"
  | "createFolder"
  | "findSpreadsheet"
  | "createSpreadsheet"
  | "listFileNames"
  | "listFiles"
  | "findByAppProperty"
  | "findAnywhereByAppProperty"
  | "setProperties"
  | "upload"
  | "download"
  | "readBytes"
  | "moveFile"
  | "parentOf"
  | "driveOf"
  | "getFile"
  | "generateIds"
  | "listPermissions"
>;

/** Every Gmail method a tool's port picks: reading for pull-email, labels for label-email. */
export type GmailPorts = Pick<
  Gmail,
  "labelId" | "listMessageIds" | "getMessage" | "getAttachment" | "getLabelIds" | "ensureLabel" | "modifyLabels"
>;

/** The Amazon side of a run, closed when the run ends. */
export interface AmazonSession {
  port: AmazonPort;
  close: () => Promise<void>;
}

/** The ports of one program. Opening one connects to it; a run opens only the ones it needs. */
export interface Ports {
  /** The spreadsheet the target names: the test copy or production. */
  openSheets(target: SpreadsheetTarget): Promise<SheetsPorts>;
  /** The program's shared drive. */
  openDrive(): Promise<DrivePorts>;
  openGmail(): Promise<GmailPorts>;
  /** Amazon; the real one opens the browser only on its first call. */
  openAmazon(): Promise<AmazonSession>;
  /** The app's Amazon profile on this Mac: its quiet check and the sign-in window. The CLI never uses it. */
  amazonSession: AmazonSessionPort;
  /** Claude Code's sign-in on this Mac. The app's to ask (AppClaude), never a run's, and the CLI never uses it. */
  claudeSession: ClaudeSessionPort;
  /** Several PDFs into one local file. */
  mergePdfs: MergePort;
  /** An email's HTML as PDF bytes. */
  printHtml: (html: string) => Promise<Buffer>;
  /** The time now; the same as `clock.now()`. */
  now: () => Date;
  /** The clock, with a pause and a repeating timer, for the run lock. */
  clock: Clock;
  /** The signed-in Google account, "Name (email)": who started a run, for the run lock. */
  whoAmI: () => Promise<string>;
}

/** Builds a program's ports. */
export type PortFactory<P extends Ports = Ports> = (program: Program) => P;
