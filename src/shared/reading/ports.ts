// The shared reader's seam: what `readScans` is given and what it gives back. Types, and the two errors Claude's
// calls fail with. The real ports are built by the callers (`receipts-inbox read`); tests
// give fakes. Nothing here sends or writes anything.

import type { Manifest, ManifestEntry } from "../../tools/receipts-inbox/manifest";
import type { FreeOutcome, Unsure } from "./free/judge";
import type { TextSource } from "./free/reading";

/** Claude is unavailable (signed out, over the limit, offline): no scan can be read, so the run stops asking. */
export class ClaudeUnavailableError extends Error {
  override name = "ClaudeUnavailableError";
}

/** Claude failed on this scan. What the next scans get says whether it was the scan or Claude. */
export class ScanFailedError extends Error {
  override name = "ScanFailedError";
}

/**
 * Claude, as the reader asks it. Both calls throw `ClaudeUnavailableError` or `ScanFailedError`. Any other error
 * counts as Claude being unavailable, so a scan is never blamed for a failure nobody has named.
 */
export interface ClaudeReader {
  /** The answer for one scan read whole: a lone copy of the file, the Read tool only. */
  readFile(scan: ManifestEntry): Promise<unknown>;
  /** The answer from the scan's cleaned text only: on stdin, no file, no tools. */
  readText(text: string): Promise<unknown>;
}

/** A scan's text, one string per page, and where it came from. */
export interface ScanText {
  pages: string[];
  source: TextSource;
}

export interface ReaderPorts {
  /** The scan's own text layer, one string per page; null when it has none or isn't a PDF. Local: nothing leaves the Mac. */
  textLayer(scan: ManifestEntry): Promise<string[] | null>;
  /**
   * Drive's OCR of the scan. Null unless the run is logged (a dry run, or a target with no tool spreadsheet),
   * so no OCR Doc is ever made unlogged. Throws when Drive fails, as opposed to a scan with no text on it.
   */
  ocr: ((scan: ManifestEntry) => Promise<string[]>) | null;
  /** Claude. Null when it's off: a dry run, the probe, or no sign-in. */
  claude: ClaudeReader | null;
  /**
   * Free reading: the sure rule on the scan's text. A sure scan is stored as it reads and never reaches
   * the blackout's route or Claude. Absent, every scan goes to the route. Pure; sends nothing.
   */
  freeRead?: (scan: ManifestEntry, text: ScanText) => FreeOutcome;
  /** Stores the manifest. Called after each scan that gets a reading or a hold. */
  save(manifest: Manifest): Promise<void> | void;
  log(line: string): void;
  /** Checked before each scan: the CLI's Ctrl-C, the app's Stop. */
  shouldStop?: () => boolean;
}

/** What a run of the reader did, one count per outcome. */
export interface ReadCounts {
  /** Text from the scan's own text layer. */
  textLayer: number;
  /** Text from Drive's OCR. */
  ocr: number;
  /** No usable text layer and no OCR port: left unread. */
  needsOcr: number;
  /** Read by free reading and stored; never routed or sent. */
  freeSure: number;
  /** Not sure, by the first reason; these went on to the route. */
  freeUnsure: Record<Unsure, number>;
  /** Answered by Claude from the scan whole, or would go whole while Claude is off. */
  scanRoute: number;
  /** Answered by Claude from the cleaned text, or would go as text while Claude is off. */
  textRoute: number;
  heldNoText: number;
  heldUncleaned: number;
  /**
   * Went in as unreadable: Claude answered so, its answer failed the manifest's checks, or Claude failed on the scan
   * for the third run. Scans held before Claude aren't in it.
   */
  unreadable: number;
  /** Drive's OCR failed: left for the next run. */
  waitingDrive: number;
  /** Claude failed on the scan, or became unavailable during this run: left for the next run. */
  waitingClaude: number;
  /** Unread scans the caller didn't pass in (the test-copy rule): left unread. */
  notInInbox: number;
}

/** A scan left unread for Claude: Claude was off for the whole run, or failed during it. */
export interface WaitingScan {
  fileId: string;
  why: "claude-off" | "claude-failed";
}

export interface ReadResult {
  counts: ReadCounts;
  /**
   * Scans Claude was asked about and didn't answer, by the way each went: whole, or as cleaned text. Each may have
   * been sent, so with Claude on, what left the Mac is at most these plus `counts`' two of the same names.
   */
  unanswered: Pick<ReadCounts, "scanRoute" | "textRoute">;
  /** Every scan the run reached that needs Claude and is left unread, asked about or not, in the order read. */
  waiting: WaitingScan[];
  /** File IDs of the scans that failed in this run, one in its third failed run included, in the order read. */
  failed: string[];
  /**
   * How many runs each scan has failed in, this one included: what to save and pass to the next run. A scan that
   * was read has none; every other scan keeps what it had.
   */
  failedRuns: Map<string, number>;
}
