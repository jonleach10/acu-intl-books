// Made-up months and inboxes for `file`, some rows linked by hand to a scan still in the inbox, and all that `file` does with
// one: every call to Google with all it carries, every line it prints, its report and its manifest. A call can be made to
// fail; a second run, in which nothing does, then goes on from there.

import { createHash } from "node:crypto";
import { parseAliasTable } from "../../src/tools/import-bank-statement/aliases";
import { validateManifest } from "../../src/tools/receipts-inbox/manifest";
import { buildInboxReport, fileSummaryLine } from "../../src/tools/receipts-inbox/report";
import { type InboxRunOptions, type InboxRunResult, runFile } from "../../src/tools/receipts-inbox/run";
import { FakeSheets, filledCell, type RowSpec, TEST_DRIVE, TEST_SHEET, YEAR_FOLDER } from "../amazon-receipts-fakes";
import { FakeInboxDrive } from "../receipts-inbox-fakes";
import { TEST_PROGRAM } from "./program";
import { generator } from "./property";
import { recordingKeys } from "./recording-keys";

export interface Failure {
  /** Which call to Google of the first run, from 1. */
  at: number;
  /** Refused, refused as a bad request, or, for a write, carried out with its answer lost. */
  way: "refused" | "bad request" | "landed";
  /** Every call after it fails too. */
  andAfter: boolean;
}

const WRITES = ["writeCells", "moveFile", "upload", "createFolder"];
const TABS = ["(6) June 2026", "(7) July 2026", "(8) August 2026"];
const VENDORS = ["Kaufmuster", "Example Books", "Example Garage"];
const AMOUNTS = ["€25.60", "€30.00", "€9.00"];

function world(seed: number) {
  const g = generator(seed);
  const day = (from: number, month: number) => `${String(g.int(from, from + 5)).padStart(2, "0")}.0${month}.2026`;
  const rows: Record<string, RowSpec[]> = {};
  for (const [i, tab] of TABS.entries())
    rows[tab] = g.array(0, 5, () => ({
      date: day(5, 6 + i),
      vendor: g.bool(0.1) ? "Amazon" : g.pick(VENDORS),
      amount: g.pick(AMOUNTS),
      details: g.bool(0.2) ? "Typed by hand" : "",
      // One of the inbox's scans, or a file that isn't in it.
      ...(g.bool(0.4) ? { receipt: filledCell(`s${g.int(0, 8)}`) } : {}),
    }));

  const target = () => ({ target: { tab: g.pick(TABS), row: g.int(2, 6) } });
  const scan = (id: string, over: object = {}) => ({
    fileId: id,
    driveName: `Scan ${id}.pdf`,
    md5: `md5-${g.bool(0.1) ? "same" : id}`,
    localPath: `downloads/receipts-inbox/${id}.pdf`,
    status: "new",
    read: {
      vendor: g.pick(VENDORS),
      amount: g.pick(AMOUNTS),
      date: day(3, g.int(6, 8)),
      kind: g.pick(["receipt", "receipt", "invoice"]),
      paidBy: g.pick(["card", "card", "card", "cash", "transfer"]),
      ...(g.bool(0.1) ? { card: "1111" } : {}),
    },
    ...over,
  });
  const entries = [scan("s0")];
  for (let i = 1, count = g.int(1, 8); i < count; i++) {
    const id = `s${i}`;
    const what = g.int(0, 19);
    if (what === 0) entries.push(scan(id, { read: null }));
    else if (what === 1) entries.push(scan(id, { read: { unreadable: "Too dark" } }));
    else if (what === 2) entries.push(scan(id, { discarded: "Not business" }));
    else if (what === 3) entries.push(scan(id, { duplicateOf: "Scan s0.pdf" }));
    else if (what === 4) entries.push(scan(id, { mdr: true, ...target() }));
    else if (what < 8) entries.push(scan(id, target()));
    else if (what < 12)
      entries.push(scan(id, { parts: [`Scan ${id}b.pdf`] }), scan(`${id}b`, g.bool(0.1) ? { read: null } : {}));
    else entries.push(scan(id));
  }
  return {
    rows,
    entries,
    dryRun: g.bool(0.25),
    missing: g.bool(0.2) ? "s0" : null,
    /** How often the run asks before it is told to stop; 0 for never. */
    stopAt: g.bool(0.2) ? g.int(1, 6) : 0,
  };
}

export interface Played {
  /** Of the last run; null when it threw. */
  result: InboxRunResult | null;
  /** All that the runs did and said, in order. */
  did: string;
  /** What each call to Google was, in order. */
  calls: ("write" | "read")[];
}

export async function playFile(
  seed: number,
  over: Partial<InboxRunOptions> = {},
  failure: Failure | null = null,
): Promise<Played> {
  const { rows, entries, dryRun, missing, stopAt } = world(seed);
  const sheets = new FakeSheets(rows);
  const drive = new FakeInboxDrive();
  const inbox = drive.addPath([YEAR_FOLDER, "TEST", "Receipts inbox"]);
  let manifest = validateManifest({ entries });
  for (const e of manifest.entries) if (e.fileId !== missing) drive.addScan(inbox, e.fileId, e.driveName, e.md5);

  const did: string[] = [];
  const calls: Played["calls"] = [];
  let failing = failure;
  const watched = <T extends object>(port: T): T =>
    new Proxy(port, {
      get(target, key) {
        const own: unknown = Reflect.get(target, key, target);
        if (typeof own !== "function") return own;
        const isWrite = WRITES.includes(String(key));
        return async (...args: unknown[]): Promise<unknown> => {
          // A month can have two folders, so it is asked for all of them now, in the place of the call for the one. Written as
          // that call was, the recorded worlds still hold everything else `file` does.
          did.push(`${key === "findFolders" ? "findFolder" : String(key)} ${JSON.stringify(args)}`);
          const nth = calls.push(isWrite ? "write" : "read");
          if (failing === null || nth < failing.at || (nth > failing.at && !failing.andAfter))
            return Reflect.apply(own, target, args);
          if (failing.way === "landed" && isWrite) await Reflect.apply(own, target, args);
          throw Object.assign(new Error("Backend error"), failing.way === "bad request" ? { code: 400 } : {});
        };
      },
    });

  const run = async (stopsAt: number): Promise<InboxRunResult | null> => {
    let asked = 0;
    let result: InboxRunResult;
    try {
      result = await runFile(
        {
          sheets: watched(sheets),
          drive: watched(drive),
          mergePdfs: async (paths, out) => {
            did.push(`merge ${paths.join(", ")} into ${out}`);
            return { pages: 2, md5: "md5-merged" };
          },
          log: (line) => did.push(line),
          keys: recordingKeys(did).keys,
          shouldStop: () => stopsAt > 0 && ++asked >= stopsAt,
        },
        {
          dryRun,
          manifest,
          aliases: parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
          program: TEST_PROGRAM,
          years: [2026],
          mergedDir: "downloads/receipts-inbox/merged",
          targets: { sheet: TEST_SHEET, drive: TEST_DRIVE, production: false },
          ...over,
        },
      );
    } catch (err) {
      // The entry point prints the message, and saves no manifest.
      did.push(`threw ${String(err)}`);
      return null;
    }
    const saved = JSON.stringify(result.manifest, null, 1);
    const context = { date: "2026-09-01", sheetLabel: "Test sheet", driveLabel: "Test folder" };
    did.push(fileSummaryLine(result), buildInboxReport(result, context).toString(), saved);
    manifest = validateManifest(JSON.parse(saved));
    return result;
  };
  let result = await run(stopAt);
  if (failing !== null) {
    failing = null;
    result = await run(0);
  }
  return { result, did: did.join("\n"), calls };
}

export const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 8);
