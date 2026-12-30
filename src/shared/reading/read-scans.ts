// The shared reader's loop: reads each unread scan in turn, with the blackout deciding first what goes
// to Claude. Pure over its ports: it sends and writes only through them.

import { scrubBankIds } from "../bank-ids";
import { holdMessage, isUsableText, routeScan } from "../blackout";
import type { Manifest, ManifestEntry } from "../../tools/receipts-inbox/manifest";
import { applyReading, unreadScans } from "./apply";
import { CLAUDE_TEXT } from "./claude-status";
import { UNSURE, type Unsure } from "./free/judge";
import { toRawReading } from "./free/reading";
import {
  type ReadCounts,
  type ReaderPorts,
  type ReadResult,
  ScanFailedError,
  type ScanText,
  type WaitingScan,
} from "./ports";

/** A scan that fails in this many runs goes to the admin. */
const MAX_FAILED_RUNS = 3;
/** This many scans failing in a row, with no answer between them, mean Claude is unavailable. */
const MAX_FAILED_IN_A_ROW = 5;

/** A scan Claude failed on, and the error's message. */
interface FailedScan {
  scan: ManifestEntry;
  why: string;
}

function emptyCounts(): ReadCounts {
  return {
    textLayer: 0,
    ocr: 0,
    needsOcr: 0,
    freeSure: 0,
    // One count for each reason the sure rule can give, in its order.
    freeUnsure: Object.fromEntries(UNSURE.map((why) => [why, 0])) as Record<Unsure, number>,
    scanRoute: 0,
    textRoute: 0,
    heldNoText: 0,
    heldUncleaned: 0,
    unreadable: 0,
    waitingDrive: 0,
    waitingClaude: 0,
    notInInbox: 0,
  };
}

/**
 * The scan's text and where it came from: its own text layer when that's usable, else
 * Drive's OCR. Null when the text layer isn't usable and there's no OCR port. Throws when Drive fails.
 *
 * The text layer counts as usable only when every page is: a page with no text layer of its own (a scanned
 * payment slip after a born-digital invoice) can't be checked for bank details from it, and the scan would
 * otherwise go to Claude whole with that page unchecked.
 */
export async function scanText(
  scan: ManifestEntry,
  ports: Pick<ReaderPorts, "textLayer" | "ocr">,
): Promise<ScanText | null> {
  const layer = await ports.textLayer(scan);
  if (layer !== null && layer.length > 0 && layer.every((page) => isUsableText([page]))) {
    return { pages: layer, source: "text-layer" };
  }
  if (ports.ocr === null) return null;
  return { pages: await ports.ocr(scan), source: "ocr" };
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Reads each unread scan the caller passes in, in manifest order, and stores what it finds. Unread scans
 * not passed in are counted, never read (the caller's filter, such as the test-copy rule). Per scan:
 *
 * 1. Text: the text layer, else Drive's OCR. With no OCR port the scan needs OCR; when Drive fails it waits.
 *    Either way it stays unread.
 * 2. Free reading, when the slot is given: a sure reading is stored and the scan is never routed or sent.
 * 3. The blackout's route: held for a person with the reason, or Claude reads the scan whole, or only
 *    its cleaned text.
 * 4. Claude off for the run: a routed scan is counted as it would go and listed as waiting. Claude unavailable:
 *    that scan and every later one that needs Claude wait, Claude isn't asked again, and the run goes on.
 * 5. Claude failing on a scan: Claude is asked about the next one. An answer shows that Claude works, so every scan
 *    that failed in a row just before it is counted as failed in this run. Five failures in a row mean Claude is
 *    unavailable, and none of them is counted. A run that ends on one failure counts it. One that ends on two to
 *    four in a row, or is stopped before the next answer, can't tell, so it counts none.
 * 6. A scan that failed waits for the next run, counted or not. In its third counted run it's stored as unreadable,
 *    for the admin.
 * 7. Every reading and hold is stored through `applyReading`, and saved after each scan.
 *
 * `failedRuns` is how many earlier runs each scan failed in, by file ID: the last run's `failedRuns`.
 */
export async function readScans(
  manifest: Manifest,
  scans: readonly ManifestEntry[],
  ports: ReaderPorts,
  failedRuns: ReadonlyMap<string, number> = new Map(),
): Promise<ReadResult> {
  const counts = emptyCounts();
  const waiting: WaitingScan[] = [];
  const failed: string[] = [];
  const nowFailedRuns = new Map(failedRuns);
  const unanswered = { scanRoute: 0, textRoute: 0 };
  let current = manifest;
  // The scans Claude failed on since its last answer, until something says whether it was the scans or Claude.
  let untold: FailedScan[] = [];
  let stopped = false;

  const log = (line: string): void => ports.log(scrubBankIds(line));
  const wait = (scan: ManifestEntry): void => {
    counts.waitingClaude++;
    waiting.push({ fileId: scan.fileId, why: "claude-failed" });
  };
  /** Claude was unavailable, or nobody can tell: the scans in `untold` wait, and none is counted as failed. */
  const leaveUncounted = (): void => {
    for (const { scan, why } of untold) {
      wait(scan);
      log(`${scan.driveName}: Claude didn't answer (${why}). It waits for the next run.`);
    }
    untold = [];
  };
  /** The scan failed in this run. True when it was the third, and it's now stored as unreadable: save it. */
  const countFailed = ({ scan, why }: FailedScan): boolean => {
    const runs = (nowFailedRuns.get(scan.fileId) ?? 0) + 1;
    nowFailedRuns.set(scan.fileId, runs);
    failed.push(scan.fileId);
    if (runs < MAX_FAILED_RUNS) {
      wait(scan);
      log(`${scan.driveName}: Claude couldn't read it (${why}). The next run tries again.`);
      return false;
    }
    current = applyReading(current, scan.fileId, { readable: false, reason: CLAUDE_TEXT.couldntRead }).manifest;
    counts.unreadable++;
    log(`${scan.driveName}: Claude couldn't read it in ${runs} runs (${why}). It's stored as unreadable.`);
    return true;
  };

  // Null once Claude is off for the rest of the run: from the start, or once it's unavailable.
  let claude = ports.claude;
  const passed = new Set(scans.map((s) => s.fileId));
  const unread = unreadScans(manifest);
  const toRead = unread.filter((s) => passed.has(s.fileId));
  counts.notInInbox = unread.length - toRead.length;
  for (const scan of toRead) {
    if (ports.shouldStop?.()) {
      stopped = true;
      break;
    }
    let text: ScanText | null;
    try {
      text = await scanText(scan, ports);
    } catch (err) {
      counts.waitingDrive++;
      ports.log(scrubBankIds(`${scan.driveName}: couldn't get its text (${message(err)}). The next run tries again.`));
      continue;
    }
    if (text === null) {
      counts.needsOcr++;
      continue;
    }
    counts[text.source === "text-layer" ? "textLayer" : "ocr"]++;

    if (ports.freeRead !== undefined) {
      const outcome = ports.freeRead(scan, text);
      if (outcome.sure) {
        const applied = applyReading(current, scan.fileId, {
          readable: true,
          ...toRawReading(outcome.reading, text.source),
        });
        // A sure scan is stored and never routed or sent. One the manifest refuses goes on to the route, so
        // Claude can still read it, rather than going in as unreadable.
        if (applied.readable) {
          current = applied.manifest;
          nowFailedRuns.delete(scan.fileId);
          counts.freeSure++;
          await ports.save(current);
          continue;
        }
      } else {
        counts.freeUnsure[outcome.why]++;
      }
    }

    const route = routeScan(text.pages);
    if (route.route === "hold") {
      current = applyReading(current, scan.fileId, { readable: false, reason: holdMessage(route.reason) }).manifest;
      counts[route.reason === "no-text" ? "heldNoText" : "heldUncleaned"]++;
    } else {
      const routeCount = route.route === "scan" ? "scanRoute" : "textRoute";
      if (claude === null) {
        // Off for the whole run: counted as it would go (a dry run's "would send"). Unavailable since: waiting.
        if (ports.claude === null) {
          counts[routeCount]++;
          waiting.push({ fileId: scan.fileId, why: "claude-off" });
        } else wait(scan);
        continue;
      }
      let answer: unknown;
      try {
        answer = route.route === "scan" ? await claude.readFile(scan) : await claude.readText(route.text);
      } catch (err) {
        // It was asked about, so it may have been sent.
        unanswered[routeCount]++;
        if (err instanceof ScanFailedError && untold.length + 1 < MAX_FAILED_IN_A_ROW) {
          untold.push({ scan, why: message(err) });
          continue;
        }
        // Claude is unavailable: this scan, those that failed in a row just before it, and every later one that
        // needs Claude wait for the next run. None is counted as failed.
        claude = null;
        leaveUncounted();
        wait(scan);
        log(
          `${scan.driveName}: Claude didn't answer (${message(err)}). It and the rest that need Claude wait for the next run.`,
        );
        continue;
      }
      // Claude answered, so the scans it failed on just before this one are what failed. The save below stores them.
      for (const one of untold) countFailed(one);
      untold = [];
      const applied = applyReading(current, scan.fileId, answer);
      current = applied.manifest;
      nowFailedRuns.delete(scan.fileId);
      counts[routeCount]++;
      if (!applied.readable) counts.unreadable++;
    }
    await ports.save(current);
  }
  // The run ended with no answer after these. One alone counts as failed; several look like Claude.
  const [last, ...others] = untold;
  if (last === undefined || others.length > 0 || stopped) leaveUncounted();
  else if (countFailed(last)) await ports.save(current);
  return { counts, unanswered, waiting, failed, failedRuns: nowFailedRuns };
}
